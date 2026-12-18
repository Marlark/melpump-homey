'use strict';

const {
  MIN_KWH_FOR_COP, WIDGET_MODES, WIDGET_ACTIONS, DAY_HISTORY_DAYS,
} = require('./constants');
const {
  toBoolean, round, ratio, dateInZone, dateTimeInZone, shiftDate,
} = require('./helpers');

// Alarms shown when the widget's alarm row is opened.
const WIDGET_ALARMS = 5;

/**
 * The dashboard widget: its status and its buttons.
 * Part of HeatPumpDevice (drivers/heatpump/device.js), which adds these methods to itself.
 */
class HeatPumpWidget {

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
   */
  async runWidgetAction(action) {
    const run = Object.prototype.hasOwnProperty.call(WIDGET_ACTIONS, action) ? WIDGET_ACTIONS[action] : null;
    if (!run) throw new Error(`Unknown widget action: ${action}`);
    this.debug(`Widget action ${action}`);
    await run(this);
  }

}

module.exports = HeatPumpWidget;
