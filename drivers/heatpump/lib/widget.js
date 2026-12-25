'use strict';

const {
  MIN_KWH_FOR_COP, WIDGET_MODES, WIDGET_ACTIONS, WIDGET_VALUE_ACTIONS, DAY_HISTORY_DAYS, TARGET_CAPABILITIES,
  TARGET_LIMITS, ZONES,
} = require('./constants');
const {
  toBoolean, round, ratio, dateInZone, dateTimeInZone, shiftDate, toNumber,
} = require('./helpers');

// Alarms shown when the widget's alarm row is opened.
const WIDGET_ALARMS = 5;

// Only for the type check: the base class declares every member of the device (see types.d.ts).
const Base = /** @type {typeof import('../types').HeatPumpBase} */ (/** @type {unknown} */ (Object));

/**
 * The dashboard widget: its status and its buttons.
 * Part of HeatPumpDevice (drivers/heatpump/device.js), which adds these methods to itself.
 */
class HeatPumpWidget extends Base {

  /**
   * Energy and heat per day for the last DAY_HISTORY_DAYS days, oldest first, for the bar
   * chart. A day MelPump has not reported yet uses the app's own estimate; a day without
   * either has no figures (the history starts when the app is updated).
   * @param {string} today YYYY-MM-DD in the heat pump's time zone
   */
  getDayHistory(today) {
    const days = [];
    for (let i = DAY_HISTORY_DAYS - 1; i >= 0; i -= 1) {
      const day = shiftDate(today, -i);
      const final = this.dayHistory[day];
      const estimate = this.energyEstimates[day];
      if (final) {
        days.push({ day, kWh: final.kWh, heat: final.heat, estimated: false });
      } else if (typeof estimate === 'number' && estimate > 0) {
        const heat = this.heatEstimates[day];
        days.push({ day, kWh: round(estimate, 2), heat: typeof heat === 'number' ? round(heat, 2) : null, estimated: true });
      } else {
        days.push({ day, kWh: null, heat: null, estimated: false });
      }
    }
    return days;
  }

  /**
   * The latest alarms of the app's own history, newest first, with the time in the heat
   * pump's time zone. The text comes from MelPump: the widget shows it as plain text.
   */
  getRecentAlarms() {
    return this.alarmHistory.slice(-WIDGET_ALARMS).reverse().map((entry) => {
      const text = this.alarmText({ type: entry.type, typeLabel: entry.label, message: entry.message });
      return {
        time: dateTimeInZone(new Date(entry.at), this.deviceTimezone).slice(5),
        text: String(text).slice(0, 120),
        acknowledged: entry.acknowledged === true,
      };
    });
  }

  /**
   * @param {string} capability
   * @returns {*} its value, or null when the device doesn't have it (hidden or not set up)
   */
  widgetValue(capability) {
    return this.hasCapability(capability) ? this.getCapabilityValue(capability) : null;
  }

  /**
   * The cost widget. The cost capabilities only exist once an electricity price is set;
   * without one `set` is false and the widget explains how to set it.
   * @param {string} today YYYY-MM-DD
   */
  getWidgetCost(today) {
    const price = this.widgetValue('melpump_electricity_price');
    const yesterday = this.dayHistory[shiftDate(today, -1)];
    const energy = this.energyEstimates[today];
    return {
      set: price !== null,
      price,
      today: this.widgetValue('melpump_cost_today'),
      yesterday: this.widgetValue('melpump_cost_yesterday'),
      month: this.widgetValue('melpump_cost_this_month'),
      energyToday: energy !== undefined ? round(energy, 1) : null,
      energyYesterday: yesterday ? yesterday.kWh : null,
      energyMonth: this.widgetValue('melpump_energy_this_month'),
    };
  }

  /**
   * The zone widget: room and target temperature of each zone the heat pump has.
   */
  getWidgetZones() {
    const zones = [];
    for (const zone of ZONES) {
      const target = this.widgetValue(TARGET_CAPABILITIES[zone]);
      if (zone === '2' && !this.hasCapability(TARGET_CAPABILITIES[zone])) continue;
      const adjustment = this.temperatureAdjustments[zone];
      zones.push({
        zone,
        room: this.widgetValue(zone === '1' ? 'measure_temperature' : 'measure_temperature.zone2'),
        target,
        mode: this.widgetValue(zone === '1' ? 'melpump_zone_mode' : 'melpump_zone_mode.zone2'),
        active: this.widgetValue(zone === '1' ? 'melpump_zone_active' : 'melpump_zone_active.zone2'),
        // A change made for a number of hours (Flow action): when it ends.
        adjustedUntil: adjustment && adjustment.until ? adjustment.until : null,
      });
    }
    return { zones, min: TARGET_LIMITS.min, max: TARGET_LIMITS.max, step: 0.5 };
  }

  /**
   * The control widget. MelPump doesn't report quiet mode or holiday: those two are what was
   * last set from Homey, and the widget says so.
   */
  getWidgetControl() {
    const settings = this.deviceSettings || {};
    return {
      quiet: this.widgetValue('melpump_quiet_switch') ?? this.getStoreValue('quietSet') ?? null,
      holiday: this.widgetValue('melpump_holiday_switch') ?? (this.holidayUntil ? true : (this.getStoreValue('holidaySet') ?? null)),
      holidayUntil: this.holidayUntil || null,
      saving: this.widgetValue('melpump_saving_mode'),
      night: this.widgetValue('melpump_night_mode'),
      presets: {
        home: toNumber(settings.quickIndoorHomeTemperature),
        away: toNumber(settings.quickIndoorAwayTemperature),
      },
      target: this.widgetValue('target_temperature'),
    };
  }

  /**
   * The efficiency widget: COP now, today, yesterday and against what is normal for the
   * outdoor temperature.
   * @param {string} today YYYY-MM-DD
   */
  getWidgetEfficiency(today) {
    const run = this.runStats[today];
    const normal = this.getStoreValue('copNormal');
    return {
      cop: this.widgetValue('measure_cop'),
      yesterday: this.widgetValue('melpump_cop_yesterday'),
      // Normal heating COP at the outdoor temperature of the last compared day; not an old
      // one, e.g. from before the summer.
      normal: normal && normal.day >= shiftDate(today, -2) ? normal.cop : null,
      vsNormal: this.widgetValue('melpump_cop_vs_normal'),
      month: this.widgetValue('melpump_cop_this_month'),
      scop30: this.widgetValue('melpump_scop_30d'),
      starts: run ? run.starts : null,
    };
  }

  /**
   * The health widget. Read from the app's own records, not from capabilities, because the
   * run statistics capabilities can be hidden in the device settings.
   * @param {string} today YYYY-MM-DD
   */
  getWidgetHealth(today) {
    const run = this.runStats[today];
    const legionellaDays = this.getStoreValue('legionellaDays');
    return {
      flowRate: this.widgetValue('melpump_flow_rate'),
      deltaT: this.widgetValue('melpump_delta_t'),
      defrosts: run ? run.defrosts : null,
      defrostMinutes: run ? Math.round(run.defrostMinutes) : null,
      immersionMinutes: run ? Math.round(run.immersionMinutes) : null,
      boosterMinutes: run ? Math.round(run.boosterMinutes) : null,
      legionellaDays: typeof legionellaDays === 'number' ? legionellaDays : null,
      service: this.serviceDueDate('service'),
      filter: this.serviceDueDate('filter'),
      today,
    };
  }

  /**
   * The solar widget. `present` is false when MelPump reports no solar mode.
   */
  getWidgetSolar() {
    return {
      // MelPump reports solar mode as on or off when the solar function is set up, else nothing.
      present: this.widgetValue('melpump_solar_mode') !== null,
      active: this.widgetValue('melpump_solar_mode'),
      forcedUntil: this.forcedSolarUntil || null,
      shareYesterday: this.widgetValue('melpump_solar_share_yesterday'),
      energyToday: this.widgetValue('melpump_solar_energy_today'),
      energyYesterday: this.widgetValue('melpump_solar_energy_yesterday'),
      timeToday: this.widgetValue('melpump_solar_time_today'),
    };
  }

  /**
   * Sets a zone's target temperature from the widget. The value is checked, rounded to half
   * a degree and kept inside the limits. It goes the same way as the target temperature
   * capability, so a temporary change made for a number of hours does not restore over it.
   * @param {string} zone "1" or "2"
   * @param {number} value
   */
  async setZoneTargetFromWidget(zone, value) {
    const capability = TARGET_CAPABILITIES[zone];
    const number = typeof value === 'number' ? value : NaN;
    if (!capability || !this.hasCapability(capability) || !Number.isFinite(number)) {
      throw new Error(this.homey.__('device.invalid_temperature_change'));
    }
    const target = Math.min(TARGET_LIMITS.max, Math.max(TARGET_LIMITS.min, Math.round(number * 2) / 2));
    await this.chooseTargetTemperature(zone, target);
    await this.updateCapabilities({ [capability]: target });
  }

  /**
   * Everything the dashboard widget shows for this heat pump.
   */
  getWidgetStatus() {
    const value = (capability) => (this.hasCapability(capability) ? this.getCapabilityValue(capability) : null);
    const operation = value('melpump_operation_state');
    const today = dateInZone(new Date(), this.deviceTimezone);
    const energy = this.energyEstimates[today];
    const heat = this.heatEstimates[today];
    const run = this.runStats[today];

    return {
      deviceId: this.deviceId,
      name: this.getName(),
      available: this.getAvailable(),
      unavailableMessage: this.unavailableMessage || null,
      // Same order as the device warning: offline, subscription, missing data.
      warning: this.offlineReason || this.subscriptionWarning || this.dataWarning || null,
      operation: operation ? this.enumTitle('melpump_operation_state', operation) : null,
      // Raw state id, so the widget can pick a color; the title is in `operation`.
      operationState: operation,
      cop: value('measure_cop'),
      copYesterday: value('melpump_cop_yesterday'),
      power: value('measure_power'),
      heatOutput: value('melpump_heat_output'),
      outdoor: value('measure_temperature.outdoor'),
      room: value('measure_temperature'),
      tank: value('melpump_tank_temperature'),
      tankTarget: value('target_temperature.tank'),
      flow: value('measure_temperature.flow'),
      powerHistory: this.powerHistory,
      powerDay: this.powerDay.map(([time, kW]) => [time, round(kW, 3)]),
      modes: Object.entries(WIDGET_MODES)
        .filter(([capability]) => value(capability) === true)
        .map(([, id]) => id),
      // Live estimates, recalculated from MelPump's history after a restart or gap.
      today: {
        energy: energy !== undefined ? round(energy, 1) : null,
        heat: heat !== undefined ? round(heat, 1) : null,
        cop: energy >= MIN_KWH_FOR_COP && heat !== undefined ? ratio(heat, energy) : null,
        starts: run ? run.starts : null,
      },
      alarms: {
        unacknowledged: this.unacknowledgedAlarms ?? null,
        last: this.lastAlarmText || null,
        recent: this.getRecentAlarms(),
      },
      history: this.getDayHistory(today),
      // For the hot water widget.
      lastLegionella: value('melpump_last_legionella'),
      boost: {
        // Only a boost the app started is known (MelPump doesn't report the toggle).
        on: Boolean(this.boostUntil),
        until: this.boostUntil || null,
      },
      // For the cost, zone, control, efficiency, health and solar widgets.
      cost: this.getWidgetCost(today),
      zones: this.getWidgetZones(),
      control: this.getWidgetControl(),
      efficiency: this.getWidgetEfficiency(today),
      health: this.getWidgetHealth(today),
      solar: this.getWidgetSolar(),
      updatedAt: this.lastStateAt || null,
      // How often the values are read, so the widget doesn't call the data old too soon.
      pollIntervalMs: this.pollIntervalMs(),
      // Homey's clock, so the widget can show the data age right on a phone whose clock differs.
      serverTime: Date.now(),
      canWrite: this.getStoreValue('writeAccess') !== false,
      savingOn: this.deviceSettings ? toBoolean(this.deviceSettings.smartEnergyActive) : null,
    };
  }

  /**
   * A quick button in the dashboard widget. Only the actions in WIDGET_ACTIONS.
   * @param {string} action
   * @param {number} [value] for the actions that carry one (zone temperature)
   */
  async runWidgetAction(action, value) {
    const has = (table) => Object.prototype.hasOwnProperty.call(table, action);
    if (has(WIDGET_VALUE_ACTIONS)) {
      this.debug(`Widget action ${action} ${value}`);
      await WIDGET_VALUE_ACTIONS[action](this, value);
      return;
    }
    const run = has(WIDGET_ACTIONS) ? WIDGET_ACTIONS[action] : null;
    if (!run) throw new Error(`Unknown widget action: ${action}`);
    this.debug(`Widget action ${action}`);
    await run(this);
  }

}

module.exports = HeatPumpWidget;
