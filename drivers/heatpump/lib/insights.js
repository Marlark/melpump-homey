'use strict';

const {
  COP_BUCKET_DEGREES, COP_MIN_SAMPLES, COP_MAX_SAMPLES, COP_MIN_HEATING_KWH, COP_MIN_PERCENT_BELOW,
  COP_LEARN_MAX_PERCENT_BELOW, UNKNOWN_COUNT, UNKNOWN_VALUE, MONTH_REPORT_DAYS, MONTH_REPORT_MIN_SEEN, MORNING_SUMMARY_HOUR,
} = require('./constants');
const {
  toNumber, round, sum, ratio, median, shiftMonth, shiftDate, dateInZone, dateTimeInZone, comparableMonth,
} = require('./helpers');

// Only for the type check: the base class declares every member of the device (see types.d.ts).
const Base = /** @type {typeof import('../types').HeatPumpBase} */ (/** @type {unknown} */ (Object));

/**
 * What happens once a day, when MelPump has published yesterday's final figures: the COP
 * is compared with the heat pump's own history, and "Yesterday's statistics" fires.
 * Neither needs an API request of its own.
 * Part of HeatPumpDevice (drivers/heatpump/device.js), which adds these methods to itself.
 */
class HeatPumpInsights extends Base {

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
   * The morning summary (device setting "morning_summary"): a timeline notification with
   * yesterday's figures and alarms, once a day from MORNING_SUMMARY_HOUR, as soon as MelPump
   * has the final figures. No request: the figures the app already has.
   */
  async checkMorningSummary() {
    if (this.getSetting('morning_summary') !== true) return;
    const now = dateTimeInZone(new Date(), this.deviceTimezone);
    if (Number(now.slice(11, 13)) < MORNING_SUMMARY_HOUR) return;
    const day = shiftDate(now.slice(0, 10), -1);
    const figures = this.dayHistory[day];
    if (!figures || this.getStoreValue('morningSummarySent') === day) return;
    await this.setStoreValue('morningSummarySent', day).catch(this.error);

    const parts = [this.homey.__('device.morning_summary', {
      name: this.getName(),
      kwh: round(figures.kWh, 1),
      heat: round(figures.heat, 1),
      cop: ratio(figures.heat, figures.kWh) ?? '-',
    })];
    const cost = this.dayCost(day, figures.kWh);
    if (cost !== null) parts.push(this.homey.__('device.morning_summary_cost', { cost: round(cost, 2) }));
    const alarms = this.alarmHistory.filter((entry) => dateInZone(new Date(entry.at), this.deviceTimezone) === day);
    if (alarms.length) {
      const names = [...new Set(alarms.map((entry) => entry.label))].join(', ');
      parts.push(this.homey.__('device.morning_summary_alarms', { count: alarms.length, names }));
    } else {
      parts.push(this.homey.__('device.morning_summary_no_alarms'));
    }
    await this.homey.notifications.createNotification({ excerpt: parts.join(' ') }).catch(this.error);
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
    const yearAgo = shiftMonth(last, -12);
    const lastYear = comparableMonth(months[yearAgo], yearAgo);
    if (lastYear) {
      parts.push(this.homey.__('device.month_report_last_year', { kwh: round(lastYear.kWh, 0), cop: ratio(lastYear.heat, lastYear.kWh) }));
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

    await this.driver.yesterdayStatisticsTrigger
      .trigger(this, this.statisticsTokens(day, sum(data, 'Total'), sum(data, 'ProducedTotal'), outdoor))
      .catch(this.error);
  }

  /**
   * The tokens of one day's statistics, for the trigger and the "Read" action card.
   * @param {string} day YYYY-MM-DD
   * @param {number} used kWh
   * @param {number} heat kWh
   * @param {number|null} outdoor
   */
  statisticsTokens(day, used, heat, outdoor) {
    const runs = this.runStats[day];
    const cost = this.dayCost(day, used);
    return {
      date: day,
      energy: round(used, 2),
      heat: round(heat, 2),
      cop: ratio(heat, used) ?? 0,
      compressor_starts: runs ? runs.starts : UNKNOWN_COUNT,
      compressor_hours: runs ? round(runs.hours, 1) : UNKNOWN_COUNT,
      outdoor: outdoor === null ? UNKNOWN_VALUE : round(outdoor, 1),
      cost: cost === null ? UNKNOWN_VALUE : round(cost, 2),
    };
  }

  /**
   * The "Read yesterday's statistics" Flow action. No request: the figures the app already has.
   */
  async readYesterdayStatistics() {
    const day = shiftDate(dateInZone(new Date(), this.deviceTimezone), -1);
    const figures = this.dayHistory[day];
    if (!figures) throw new Error(this.homey.__('device.statistics_not_ready'));
    return this.statisticsTokens(day, figures.kWh, figures.heat, this.getCapabilityValue('melpump_outdoor_avg_yesterday'));
  }

  /**
   * The "Read the status" Flow action. Number tokens can't be empty, see UNKNOWN_VALUE.
   */
  async readStatus() {
    const number = (capability) => this.getCapabilityValue(capability) ?? UNKNOWN_VALUE;
    const title = (capability) => {
      const value = this.getCapabilityValue(capability);
      return value === null ? '-' : this.enumTitle(capability, value);
    };
    return {
      mode: title('melpump_mode'),
      operation: title('melpump_operation_state'),
      room: number('measure_temperature'),
      tank: number('melpump_tank_temperature'),
      flow: number('measure_temperature.flow'),
      return: number('measure_temperature.return'),
      outdoor: number('measure_temperature.outdoor'),
      power: number('measure_power'),
      cop: number('measure_cop'),
      compressor: (this.getCapabilityValue('melpump_compressor_frequency') || 0) > 0,
      online: !this.offlineReason && this.getAvailable(),
    };
  }

}

module.exports = HeatPumpInsights;
