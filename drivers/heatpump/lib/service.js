'use strict';

const { SERVICE_KINDS } = require('./constants');
const { dateInZone, addMonths, isValidDate } = require('./helpers');

// Only for the type check: the base class declares every member of the device (see types.d.ts).
const Base = /** @type {typeof import('../types').HeatPumpBase} */ (/** @type {unknown} */ (Object));

/**
 * Service reminders: the date of the last service and of the last filter cleaning (device
 * settings, or the "Service done" Flow action) with an interval in months. When the
 * time is up, once per due date, the "Service is due" trigger fires and a timeline
 * notification is shown. Makes no requests to MelPump.
 * Part of HeatPumpDevice (drivers/heatpump/device.js), which adds these methods to itself.
 */
class HeatPumpService extends Base {

  /**
   * The day a kind of service is due, or null when it is off or has no valid date.
   * @param {string} kind key of SERVICE_KINDS
   * @returns {string|null} YYYY-MM-DD
   */
  serviceDueDate(kind) {
    const { last, months } = SERVICE_KINDS[kind];
    const lastDone = String(this.getSetting(last) || '').trim();
    const interval = Number(this.getSetting(months));
    if (!isValidDate(lastDone) || !(interval > 0)) return null;
    return addMonths(lastDone, Math.round(interval));
  }

  /**
   * Once a day: reminds of a service that is due and wasn't reminded of before. What was
   * reminded of is stored by due date, so a restart doesn't remind again and a new date
   * (after "Service done" or a new interval) is reminded of again.
   */
  async checkService() {
    const today = dateInZone(new Date(), this.deviceTimezone);
    if (this.serviceCheckedDay === today) return;
    this.serviceCheckedDay = today;

    const reminded = { ...(this.getStoreValue('serviceReminded') || {}) };
    let changed = false;
    for (const [kind, { notification }] of Object.entries(SERVICE_KINDS)) {
      const due = this.serviceDueDate(kind);
      if (!due || today < due || reminded[kind] === due) continue;
      reminded[kind] = due;
      changed = true;
      this.log(`Service due: ${kind}, ${due}`);
      await this.driver.serviceDueTrigger
        .trigger(this, { kind, due_date: due }, { kind })
        .catch(this.error);
      if (this.getSetting('service_notifications') !== false) await this.notify(notification);
    }
    if (changed) await this.setStoreValue('serviceReminded', reminded).catch(this.error);
  }

  /**
   * The "Service done" Flow action: today is the new date of the last service or filter cleaning.
   * @param {string} kind key of SERVICE_KINDS
   */
  async markServiceDone(kind) {
    if (!SERVICE_KINDS[kind]) throw new Error(this.homey.__('device.invalid_function', { fn: kind }));
    await this.setSettings({ [SERVICE_KINDS[kind].last]: dateInZone(new Date(), this.deviceTimezone) });
    // The next check is tomorrow's, but the next due date is already new.
    this.serviceCheckedDay = null;
  }

  /**
   * Refuses a date setting that is not a date. Used by onSettings.
   * @param {object} newSettings
   * @param {string[]} changedKeys
   */
  validateServiceSettings(newSettings, changedKeys) {
    for (const { last } of Object.values(SERVICE_KINDS)) {
      const value = String(newSettings[last] || '').trim();
      if (changedKeys.includes(last) && value !== '' && !isValidDate(value)) {
        throw new Error(this.homey.__('device.invalid_service_date'));
      }
    }
  }

}

module.exports = HeatPumpService;
