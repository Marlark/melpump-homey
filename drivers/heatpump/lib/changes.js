'use strict';

const { CHANGE_HISTORY_MAX } = require('./constants');

// Only for the type check: the base class declares every member of the device (see types.d.ts).
const Base = /** @type {typeof import('../types').HeatPumpBase} */ (/** @type {unknown} */ (Object));

/**
 * The app's change history: every change it sends to MelPump, and every new zone mode
 * MelPump reports. Together they show whether the app sent something just before the
 * heat pump changed. Kept in the device store, because the app log is lost at a restart,
 * and shown on the app settings page (in English, like the rest of the diagnostics).
 * Part of HeatPumpDevice (drivers/heatpump/device.js), which adds these methods to itself.
 */
class HeatPumpChanges extends Base {

  /**
   * @param {string} message
   * @param {number} [at] when it happened
   */
  async recordChange(message, at = Date.now()) {
    this.log(`Change: ${message}`);
    this.changeHistory.push({ at, message: message.slice(0, 300) });
    // A change is added when MelPump answers but dated when it was sent, so a zone mode
    // seen while waiting may already be in the list.
    this.changeHistory = this.changeHistory.sort((a, b) => a.at - b.at).slice(-CHANGE_HISTORY_MAX);
    await this.setStoreValue('changeHistory', this.changeHistory).catch(this.error);
  }

  /**
   * Records a change sent to MelPump with its outcome, and the time it was sent.
   * @param {string} method name of the API client's method
   * @param {Array} values its arguments after the device id
   * @param {Promise} request the call in progress
   * @returns {Promise} the call's own result or error
   */
  async recordWrite(method, values, request) {
    const sentAt = Date.now();
    const content = values.length ? ` ${values.map((value) => JSON.stringify(value)).join(' ')}` : '';
    const sent = `Sent ${method}${content}`;
    let result;
    try {
      result = await request;
    } catch (err) {
      await this.recordChange(`${sent}: failed (${err.message})`, sentAt);
      throw err;
    }
    await this.recordChange(`${sent}: accepted`, sentAt);
    return result;
  }

}

module.exports = HeatPumpChanges;
