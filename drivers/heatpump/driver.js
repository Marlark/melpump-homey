'use strict';

const Homey = require('homey');
const MelPumpApi = require('../../lib/melpump_api');

// Action cards that change something at MelPump, for "MelPump accepted a change".
const WRITE_CARDS = new Set([
  'set_melpump_mode', 'set_function', 'set_saving_mode', 'force_solar_mode', 'force_solar_until', 'quiet_until',
  'clear_solar_mode', 'set_hot_water_temperature', 'apply_preset', 'apply_hot_water_preset', 'boost_hot_water',
  'holiday_until', 'adjust_temperature', 'block_function', 'set_curve_correction', 'set_flow_temperature',
  'set_zone_mode',
]);

class HeatPumpDriver extends Homey.Driver {

  async onInit() {
    this.copChangedTrigger = this.homey.flow.getDeviceTriggerCard('cop_changed');
    this.savingModeActivatedTrigger = this.homey.flow.getDeviceTriggerCard('saving_mode_activated');
    this.savingModeDeactivatedTrigger = this.homey.flow.getDeviceTriggerCard('saving_mode_deactivated');
    this.smartEnergySwitchedOnTrigger = this.homey.flow.getDeviceTriggerCard('smart_energy_switched_on');
    this.smartEnergySwitchedOffTrigger = this.homey.flow.getDeviceTriggerCard('smart_energy_switched_off');
    this.solarModeStartedTrigger = this.homey.flow.getDeviceTriggerCard('solar_mode_started');
    this.solarModeStoppedTrigger = this.homey.flow.getDeviceTriggerCard('solar_mode_stopped');
    this.forcedSolarEndedTrigger = this.homey.flow.getDeviceTriggerCard('forced_solar_ended');
    this.solarFunctionSwitchedTrigger = this.homey.flow.getDeviceTriggerCard('solar_function_switched')
      .registerRunListener(async (args, state) => args.target === state.target && args.state === state.state);
    this.summerEcoActivatedTrigger = this.homey.flow.getDeviceTriggerCard('summer_eco_activated');
    this.summerEcoDeactivatedTrigger = this.homey.flow.getDeviceTriggerCard('summer_eco_deactivated');
    this.compressorStartedTrigger = this.homey.flow.getDeviceTriggerCard('compressor_started');
    this.compressorStoppedTrigger = this.homey.flow.getDeviceTriggerCard('compressor_stopped');
    this.targetFlowChangedTrigger = this.homey.flow.getDeviceTriggerCard('target_flow_changed');
    // state = { previous, current } tank temperature; fires only when the threshold is crossed.
    this.tankFellBelowTrigger = this.homey.flow.getDeviceTriggerCard('tank_temperature_fell_below')
      .registerRunListener(async (args, state) => state.previous >= args.temperature && state.current < args.temperature);
    this.tankRoseAboveTrigger = this.homey.flow.getDeviceTriggerCard('tank_temperature_rose_above')
      .registerRunListener(async (args, state) => state.previous <= args.temperature && state.current > args.temperature);
    this.nightModeActivatedTrigger = this.homey.flow.getDeviceTriggerCard('night_mode_activated');
    this.nightModeDeactivatedTrigger = this.homey.flow.getDeviceTriggerCard('night_mode_deactivated');
    this.errorReportedTrigger = this.homey.flow.getDeviceTriggerCard('error_reported');
    this.alarmTriggeredTrigger = this.homey.flow.getDeviceTriggerCard('alarm_triggered');
    this.legionellaCompletedTrigger = this.homey.flow.getDeviceTriggerCard('legionella_completed');
    this.alarmTypeTriggeredTrigger = this.homey.flow.getDeviceTriggerCard('alarm_type_triggered')
      .registerRunListener(async (args, state) => args.type === state.type);
    this.modeChangedTrigger = this.homey.flow.getDeviceTriggerCard('mode_changed');
    this.zoneModeChangedTrigger = this.homey.flow.getDeviceTriggerCard('zone_mode_changed')
      .registerRunListener(async (args, state) => args.zone === 'any' || args.zone === state.zone);
    // Fired at every start with the starts of the last hour; each Flow fires when its number is reached.
    this.shortCyclingTrigger = this.homey.flow.getDeviceTriggerCard('short_cycling')
      .registerRunListener(async (args, state) => state.starts === args.starts);
    // Checked every reading; the device fires them only when one of its Flows matches
    // (see anyFlowMatches), and each Flow fires when its own limit is reached.
    this.heaterOnLongTrigger = this.homey.flow.getDeviceTriggerCard('heater_on_long')
      .registerRunListener(async (args, state) => args.device.heaterLimitReached(args, state));
    this.roomTemperatureDeviatesTrigger = this.homey.flow.getDeviceTriggerCard('room_temperature_deviates')
      .registerRunListener(async (args, state) => args.device.roomDeviationReached(args, state));
    // No legionella run for a number of days: state = { previous, days }; each Flow fires when its
    // number is reached.
    this.legionellaOverdueTrigger = this.homey.flow.getDeviceTriggerCard('legionella_overdue')
      .registerRunListener(async (args, state) => state.previous < args.days && state.days >= args.days);
    // state = { previous, current } count / minutes of defrosts today; a Flow fires when its number is crossed.
    this.defrostsTodayTrigger = this.homey.flow.getDeviceTriggerCard('defrosts_today')
      .registerRunListener(async (args, state) => state.previous < args.count && state.current >= args.count);
    this.defrostMinutesTodayTrigger = this.homey.flow.getDeviceTriggerCard('defrost_minutes_today')
      .registerRunListener(async (args, state) => state.previous < args.minutes && state.current >= args.minutes);
    // Checked every reading while the compressor runs (see anyFlowMatches), like the room temperature.
    this.flowRateLowTrigger = this.homey.flow.getDeviceTriggerCard('flow_rate_low')
      .registerRunListener(async (args, state) => args.device.flowLowReached(args, state));
    this.deltaTOutOfRangeTrigger = this.homey.flow.getDeviceTriggerCard('delta_t_out_of_range')
      .registerRunListener(async (args, state) => args.device.deltaTOutOfRangeReached(args, state));
    this.serviceDueTrigger = this.homey.flow.getDeviceTriggerCard('service_due')
      .registerRunListener(async (args, state) => args.kind === 'any' || args.kind === state.kind);
    this.hotWaterReadyTrigger = this.homey.flow.getDeviceTriggerCard('hot_water_ready');
    this.operationStateChangedTrigger = this.homey.flow.getDeviceTriggerCard('operation_state_changed');
    this.yesterdayStatisticsTrigger = this.homey.flow.getDeviceTriggerCard('yesterday_statistics');
    // state = { percent } below normal; fires when it is at least the Flow's percentage.
    this.copBelowNormalTrigger = this.homey.flow.getDeviceTriggerCard('cop_below_normal')
      .registerRunListener(async (args, state) => state.percent >= args.percent);
    this.connectionLostTrigger = this.homey.flow.getDeviceTriggerCard('connection_lost')
      .registerRunListener(async (args, state) => args.device.offlineLimitReached(args, state));
    // state = { minutes } offline at the last check: matches the Flows "lost" fired for.
    this.connectionRestoredTrigger = this.homey.flow.getDeviceTriggerCard('connection_restored')
      .registerRunListener(async (args, state) => state.minutes >= args.minutes);
    // A Flow using them was added or changed: the devices read the Flows again.
    for (const card of [
      this.heaterOnLongTrigger, this.roomTemperatureDeviatesTrigger, this.connectionLostTrigger,
      this.flowRateLowTrigger, this.deltaTOutOfRangeTrigger, this.defrostMinutesTodayTrigger,
    ]) {
      if (typeof card.on === 'function') {
        card.on('update', () => this.getDevices().forEach((/** @type {import('./device')} */ device) => { device.argsCache = {}; }));
      }
    }

    this.changeAcceptedTrigger = this.homey.flow.getDeviceTriggerCard('change_accepted');

    this.registerConditions();
    this.registerActions();
    if (/** @type {import('../../app')} */ (this.homey.app).debugMode) this.logTriggers();

    this.log('HeatPump driver has been initialized');
  }

  registerConditions() {
    const capabilityIsTrue = {
      saving_mode_active: 'melpump_saving_mode',
      night_mode_running: 'melpump_night_mode',
      summer_eco_running: 'melpump_summer_eco',
      solar_mode_active: 'melpump_solar_mode',
      is_defrosting: 'melpump_defrost',
      immersion_heater_on: 'melpump_immersion_heater',
      booster_heater_on: 'melpump_booster_heater',
    };

    for (const [cardId, capability] of Object.entries(capabilityIsTrue)) {
      this.homey.flow.getConditionCard(cardId)
        .registerRunListener(async ({ device }) => device.getCapabilityValue(capability) === true);
    }

    this.homey.flow.getConditionCard('cop_above')
      .registerRunListener(async ({ device, cop }) => {
        const value = device.getCapabilityValue('measure_cop');
        return value !== null && value > cop;
      });

    this.homey.flow.getConditionCard('has_unacknowledged_alarms')
      .registerRunListener(async ({ device }) => device.hasUnacknowledgedAlarms());

    this.homey.flow.getConditionCard('compressor_running')
      .registerRunListener(async ({ device }) => (device.getCapabilityValue('melpump_compressor_frequency') || 0) > 0);

    this.homey.flow.getConditionCard('tank_temperature_above')
      .registerRunListener(async ({ device, temperature }) => {
        const value = device.getCapabilityValue('melpump_tank_temperature');
        return value !== null && value > temperature;
      });

    this.homey.flow.getConditionCard('function_active')
      .registerRunListener(async ({ device, function: fn }) => device.isFunctionActive(fn));

    this.homey.flow.getConditionCard('zone_active')
      .registerRunListener(async ({ device, zone }) => device.isZoneActive(zone));

    this.homey.flow.getConditionCard('zone_mode_is')
      .registerRunListener(async ({ device, zone, mode }) => device.isZoneMode(zone, mode));

    this.homey.flow.getConditionCard('flow_rate_below')
      .registerRunListener(async ({ device, flow }) => device.isFlowRateBelow(flow));

    this.homey.flow.getConditionCard('hot_water_ready_is')
      .registerRunListener(async ({ device }) => device.isHotWaterReady());
  }

  registerActions() {
    const actions = {
      set_melpump_mode: ({ device, mode }) => device.setMode(mode),
      set_function: ({ device, function: fn, state }) => device.setFunction(fn, state === 'on'),
      set_saving_mode: ({ device, state }) => device.setSavingMode(state === 'on'),
      force_solar_mode: ({ device, minutes }) => device.forceSolarMode(minutes),
      force_solar_until: ({ device, time }) => device.forceSolarUntil(time),
      quiet_until: ({ device, time }) => device.turnOnQuietUntil(time),
      clear_solar_mode: ({ device }) => device.clearSolarMode(),
      reset_cop_history: ({ device }) => device.resetCopHistory(),
      read_yesterday_statistics: ({ device }) => device.readYesterdayStatistics(),
      read_status: ({ device }) => device.readStatus(),
      set_hot_water_temperature: ({ device, temperature }) => device.setHotWaterTemperature(temperature),
      apply_preset: ({ device, preset }) => device.applyPreset(preset),
      apply_hot_water_preset: ({ device, preset }) => device.applyHotWaterPreset(preset),
      boost_hot_water: ({ device, minutes }) => device.boostHotWater(minutes),
      holiday_until: ({ device, date, time }) => device.turnOnHolidayUntil(date, time),
      set_electricity_price: ({ device, price }) => device.setElectricityPrice(price),
      service_done: ({ device, kind }) => device.markServiceDone(kind),
      adjust_temperature: ({
        device, zone, degrees, hours,
      }) => device.adjustTemperature(zone, degrees, hours),
      acknowledge_alarms: ({ device }) => device.acknowledgeAlarms(),
      acknowledge_alarm: ({ device, id }) => device.acknowledgeAlarm(id),
      block_function: ({ device, action, target }) => device.setBlocked(target, action === 'block'),
      set_curve_correction: ({ device, zone, correction }) => device.setCurveCorrection(zone, correction),
      set_flow_temperature: ({
        device, zone, kind, temperature,
      }) => device.setFlowTemperature(zone, kind, temperature),
      set_zone_mode: ({ device, zone, mode }) => device.setZoneMode(zone, mode),
    };

    for (const [cardId, run] of Object.entries(actions)) {
      this.homey.flow.getActionCard(cardId)
        .registerRunListener(async (args) => {
          if (/** @type {import('../../app')} */ (this.homey.app).debugMode) {
            const { device, ...rest } = args;
            this.log('[debug]', `${device.getName()}: Flow action ${cardId}`, JSON.stringify(rest));
          }
          const result = await run(args);
          if (WRITE_CARDS.has(cardId)) await this.triggerChangeAccepted(args.device, cardId);
          // The tokens of the "Read" cards.
          return result;
        });
    }
  }

  /**
   * @param {object} device
   * @param {string} cardId the action card that made the change; its title is the token
   */
  async triggerChangeAccepted(device, cardId) {
    const { title } = /** @type {any} */ (this.homey.manifest).flow.actions.find((card) => card.id === cardId);
    await this.changeAcceptedTrigger
      .trigger(device, { change: title[this.homey.i18n.getLanguage()] || title.en })
      .catch(this.error);
  }

  /**
   * Debug mode only: logs every trigger fired, with its tokens and state.
   */
  logTriggers() {
    for (const [name, card] of Object.entries(this)) {
      if (!name.endsWith('Trigger') || !card || typeof card.trigger !== 'function') continue;
      const trigger = card.trigger.bind(card);
      card.trigger = (device, tokens, state) => {
        this.log('[debug]', `${device.getName()}: trigger ${card.id || name}`, JSON.stringify(tokens || {}), state ? JSON.stringify(state) : '');
        return trigger(device, tokens, state);
      };
    }
  }

  /**
   * SDK v3 pairing. The custom "start" view emits "login" with the user's
   * melpump.com API token; the built-in list_devices template then calls the
   * "list_devices" handler (onPairListDevices has no access to the token,
   * so the handler is set here).
   */
  async onPair(session) {
    let apiKey = null;
    let devices = null;

    session.setHandler('login', async ({ apiKey: enteredKey }) => {
      const key = String(enteredKey || '').trim();
      devices = await this.fetchDevicesWithKey(key);
      apiKey = key;
      return true;
    });

    session.setHandler('warnings', async () => this.pairWarnings(apiKey, devices || []));

    session.setHandler('list_devices', async () => {
      if (!apiKey) {
        throw new Error(this.homey.__('pair.not_logged_in'));
      }

      return devices.map((device) => ({
        name: device.name,
        data: {
          id: device.id,
        },
        store: {
          apiKey,
          writeAccess: device.writeAccess,
        },
      }));
    });
  }

  /**
   * What the user should know before adding: a token that can only read, or an inactive
   * subscription. One request per heat pump; a failed check gives no warning.
   * @param {string} apiKey
   * @param {Array<{ id: string, name: string, writeAccess: boolean }>} devices
   * @returns {Promise<string[]>}
   */
  async pairWarnings(apiKey, devices) {
    const api = new MelPumpApi({ apiKey, log: (...args) => this.log('[pair]', ...args) });
    const warnings = [];
    for (const { id, name, writeAccess } of devices) {
      if (!writeAccess) warnings.push(this.homey.__('pair.warning_read_only', { name }));
      try {
        const access = await api.getDeviceAccess(id);
        if (access && access.subscriptionActive === false) {
          warnings.push(this.homey.__('pair.warning_subscription', { name }));
        }
      } catch (err) {
        this.error('Subscription check failed:', err.message);
      }
    }
    return warnings;
  }

  /**
   * Replaces the API token of an existing device, e.g. after the old token was
   * revoked or expired. The new token must have access to this same heat pump.
   * Other heat pumps using the old token get the new one too, if it has access to them.
   */
  async onRepair(session, device) {
    session.setHandler('login', async ({ apiKey: enteredKey }) => {
      const key = String(enteredKey || '').trim();
      const devices = await this.fetchDevicesWithKey(key);

      const match = devices.find((d) => d.id === device.getData().id);
      if (!match) {
        throw new Error(this.homey.__('repair.device_not_found'));
      }

      const oldKey = device.getStoreValue('apiKey');
      await device.updateApiKey(key, match.writeAccess);

      if (oldKey === key) return true;
      for (const other of /** @type {import('./device')[]} */ (this.getDevices())) {
        const access = devices.find((d) => d.id === other.getData().id);
        if (other === device || !access || other.getStoreValue('apiKey') !== oldKey) continue;
        await other.updateApiKey(key, access.writeAccess).catch(this.error);
      }
      return true;
    });
  }

  /**
   * Validates a token by listing its devices (doubles as the token check).
   * @param {string} key
   */
  async fetchDevicesWithKey(key) {
    if (!MelPumpApi.isValidKeyFormat(key)) {
      throw new Error(this.homey.__('pair.invalid_key_format'));
    }

    const api = new MelPumpApi({
      apiKey: key,
      log: (...args) => this.log('[pair]', ...args),
      debug: /** @type {import('../../app')} */ (this.homey.app).debugMode ? (...args) => this.log('[debug] [pair]', ...args) : null,
    });
    try {
      return await api.getDevices();
    } catch (err) {
      this.error('Token check failed:', err.message);
      if (err instanceof MelPumpApi.MelPumpApiError && err.isAuthError) {
        throw new Error(this.homey.__('pair.invalid_key'), { cause: err });
      }
      throw new Error(err.message, { cause: err });
    }
  }

  log(...args) {
    const app = this.homey && /** @type {import('../../app')} */ (this.homey.app);
    if (app && typeof app.recordLog === 'function') app.recordLog('log', 'driver', args);
    super.log(...args);
  }

  error(...args) {
    const app = this.homey && /** @type {import('../../app')} */ (this.homey.app);
    if (app && typeof app.recordLog === 'function') app.recordLog('error', 'driver', args);
    super.error(...args);
  }

}

module.exports = HeatPumpDriver;
