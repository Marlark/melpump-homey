'use strict';

const {
  COP_BUCKET_DEGREES, COP_MIN_SAMPLES, COP_MAX_SAMPLES, COP_MIN_HEATING_KWH, COP_MIN_PERCENT_BELOW,
  COP_LEARN_MAX_PERCENT_BELOW, UNKNOWN_COUNT, UNKNOWN_VALUE, MONTH_REPORT_DAYS, MONTH_REPORT_MIN_SEEN,
} = require('./constants');
const {
  toNumber, round, sum, ratio, median, shiftMonth,
} = require('./helpers');

/**
 * What happens once a day, when MelPump has published yesterday's final figures: the COP
 * is compared with the heat pump's own history, and "Yesterday's statistics" fires.
 * Neither needs an API request of its own.
 * Part of HeatPumpDevice (drivers/heatpump/device.js), which adds these methods to itself.
 */
class HeatPumpInsights {

  /**
   * @param {string} day yesterday, YYYY-MM-DD
   * @param {Array<object>} data MelPump's final daily energy for that day
   */
  async onFinalYesterday(day, data) {
    const outdoor = toNumber(data[0].OutdoorTemperature);
    await this.checkCopAgainstNormal(day, data, outdoor);
    await this.reportYesterdayStatistics(day, data, outdoor);
  }

  /**
   * "Normal" is the median heating COP of earlier days with about the same outdoor
   * temperature. Heating only: the share of hot water changes with the season.
   * @param {string} day YYYY-MM-DD
   * @param {Array<object>} data daily energy items
   * @param {number|null} outdoor average outdoor temperature that day
   */
  async checkCopAgainstNormal(day, data, outdoor) {
    // The same day can be fetched again (e.g. after an app update); it counts once.
    if ((this.getStoreValue('copCheckedDay') || '') >= day) return;

    const kWh = sum(data, 'Heating');
    const cop = ratio(sum(data, 'ProducedHeating'), kWh);
    if (outdoor === null || kWh < COP_MIN_HEATING_KWH || !cop) {
      await this.showCopVersusNormal(null);
      await this.setStoreValue('copNormal', null).catch(this.error);
      await this.setStoreValue('copCheckedDay', day).catch(this.error);
      return;
    }

    const history = this.getStoreValue('copHistory') || {};
    const bucket = String(Math.floor(outdoor / COP_BUCKET_DEGREES) * COP_BUCKET_DEGREES);
    const samples = history[bucket] || [];
    // Compared with the earlier days only, before this one is added.
    const normal = samples.length >= COP_MIN_SAMPLES ? median(samples) : null;
    const percent = normal ? Math.round((1 - cop / normal) * 100) : null;

    // A clearly bad day isn't learned, so a fault doesn't become the new normal.
    if (percent === null || percent <= COP_LEARN_MAX_PERCENT_BELOW) {
      history[bucket] = samples.concat(cop).slice(-COP_MAX_SAMPLES);
      await this.setStoreValue('copHistory', history).catch(this.error);
    }
    await this.setStoreValue('copCheckedDay', day).catch(this.error);
    // For the efficiency widget's dashed line.
    await this.setStoreValue('copNormal', normal ? { day, cop: round(normal, 2) } : null).catch(this.error);

    await this.showCopVersusNormal(percent === null ? null : -percent);
    if (percent !== null && percent >= COP_MIN_PERCENT_BELOW) {
      await this.driver.copBelowNormalTrigger
        .trigger(this, {
          cop, normal_cop: round(normal, 2), percent, outdoor: round(outdoor, 1),
        }, { percent })
        .catch(this.error);
    }
  }

  /**
   * @param {number|null} percent above (+) or below (-) normal, null when it can't be compared
   */
  async showCopVersusNormal(percent) {
    const capability = 'melpump_cop_vs_normal';
    if (!this.hasCapability(capability)) {
      // Added with the first comparison, once there is enough history.
      if (percent === null) return;
      await this.addCapability(capability).catch(this.error);
      if (!this.hasCapability(capability)) return;
    }
    if (this.getCapabilityValue(capability) === percent) return;
    await this.setCapabilityValue(capability, percent).catch(this.error);
  }

  /**
   * The monthly report (device setting "month_report"): a timeline notification about last
   * month, once, in the first days of the month when MelPump has its final figures.
   * @param {string} today YYYY-MM-DD
   * @param {object} months YYYY-MM -> { kWh, heat }
   */
  async reportMonth(today, months) {
    const month = today.slice(0, 7);
    const last = shiftMonth(month, -1);
    if (Number(today.slice(8, 10)) > MONTH_REPORT_DAYS || this.getStoreValue('monthReportSent') === last) return;
    const figures = months[last];
    if (!figures || !(figures.kWh > 0)) return;
    await this.setStoreValue('monthReportSent', last).catch(this.error);

    const name = new Intl.DateTimeFormat(this.homey.i18n.getLanguage(), { month: 'long', timeZone: 'UTC' })
      .format(new Date(`${last}-15T00:00:00Z`));
    const parts = [this.homey.__('device.month_report', {
      name: this.getName(),
      month: name,
      kwh: round(figures.kWh, 0),
      heat: round(figures.heat, 0),
      cop: ratio(figures.heat, figures.kWh),
    })];
    const before = months[shiftMonth(month, -2)];
    if (before && before.kWh > 0) {
      parts.push(this.homey.__('device.month_report_compare', { kwh: round(before.kWh, 0), cop: ratio(before.heat, before.kWh) }));
    }
    // The shares are measured by the app, so only when it saw most of the month.
    const modes = this.monthModes[last];
    if (modes && modes.kWh >= MONTH_REPORT_MIN_SEEN * figures.kWh) {
      parts.push(this.homey.__('device.month_report_modes', {
        saving: Math.round((modes.saving / modes.kWh) * 100),
        solar: Math.round((modes.solar / modes.kWh) * 100),
      }));
    }
    await this.homey.notifications.createNotification({ excerpt: parts.join(' ') }).catch(this.error);
  }

  /**
   * The "Reset the normal COP" Flow action: forgets the earlier days, e.g. after a new heat
   * curve, so that they are learned again.
   */
  async resetCopHistory() {
    await this.setStoreValue('copHistory', {});
    await this.setStoreValue('copNormal', null);
    await this.showCopVersusNormal(null);
    this.log('Normal COP: history reset');
  }

  /**
   * "Yesterday's statistics are ready", once per day. Number tokens can't be empty, so
   * unknown values are sent as UNKNOWN_COUNT / UNKNOWN_VALUE (see the card's hint).
   * @param {string} day YYYY-MM-DD
   * @param {Array<object>} data daily energy items
   * @param {number|null} outdoor
   */
  async reportYesterdayStatistics(day, data, outdoor) {
    if ((this.getStoreValue('statsReportedDay') || '') >= day) return;
    await this.setStoreValue('statsReportedDay', day).catch(this.error);
    // The day before the heat pump was added: not news to report.
    if (this.getStoreValue('statsFirstDay') === day) return;

    const used = sum(data, 'Total');
    const heat = sum(data, 'ProducedTotal');
    const runs = this.runStats[day];
    const cost = this.dayCost(day, used);

    await this.driver.yesterdayStatisticsTrigger
      .trigger(this, {
        date: day,
        energy: round(used, 2),
        heat: round(heat, 2),
        cop: ratio(heat, used) ?? 0,
        compressor_starts: runs ? runs.starts : UNKNOWN_COUNT,
        compressor_hours: runs ? round(runs.hours, 1) : UNKNOWN_COUNT,
        outdoor: outdoor === null ? UNKNOWN_VALUE : round(outdoor, 1),
        cost: cost === null ? UNKNOWN_VALUE : round(cost, 2),
      })
      .catch(this.error);
  }

}

module.exports = HeatPumpInsights;
