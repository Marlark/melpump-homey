'use strict';

const { COST_CAPABILITIES } = require('./constants');
const { toNumber, round, dateInZone, shiftDate } = require('./helpers');

// Only for the type check: the base class declares every member of the device (see types.d.ts).
const Base = /** @type {typeof import('../types').HeatPumpBase} */ (/** @type {unknown} */ (Object));

/**
 * Electricity cost. A Flow gives the app the price per kWh. Each day keeps the energy of
 * the live readings and what it cost at the price at that moment, which gives the day's
 * average price. A day's cost is that average times the day's best energy figure:
 * MelPump's final one, or else the app's estimate (which also covers gaps).
 * Part of HeatPumpDevice (drivers/heatpump/device.js), which adds these methods to itself.
 */
class HeatPumpCost extends Base {

  /**
   * Used by the "Set the electricity price" Flow action. Needs no API request.
   * @param {number} price per kWh, in the user's currency; may be negative
   */
  async setElectricityPrice(price) {
    const value = toNumber(price);
    if (value === null) throw new Error(this.homey.__('device.invalid_price'));

    // Added with the first price, so heat pumps without one don't get empty values.
    for (const capability of COST_CAPABILITIES) {
      if (!this.hasCapability(capability)) await this.addCapability(capability);
    }

    const today = dateInZone(new Date(), this.deviceTimezone);
    this.electricityPrice = value;
    await this.setStoreValue('electricityPrice', value);
    if (!this.priceSince) {
      this.priceSince = today;
      await this.setStoreValue('priceSince', today);
    }
    this.costDay(today).price = value;
    await this.setStoreValue('costDays', this.costDays);

    await this.setCostValue('melpump_electricity_price', value);
    await this.updateCost(today);
  }

  /**
   * @param {string} day YYYY-MM-DD; only valid once a price has been set
   * @returns {{ kWh: number, cost: number, price: number, total?: number }}
   */
  costDay(day) {
    if (!this.costDays[day]) this.costDays[day] = { kWh: 0, cost: 0, price: this.electricityPrice };
    return this.costDays[day];
  }

  /**
   * @param {string} day YYYY-MM-DD
   * @param {number} kWh used since the previous live reading
   * @param {number|null} price the price at the start of that time
   */
  addPricedEnergy(day, kWh, price) {
    if (price === null || price === undefined) return;
    const entry = this.costDay(day);
    entry.kWh += kWh;
    entry.cost += kWh * price;
    entry.price = price;
  }

  /**
   * MelPump's energy for a completed day. Days before the first price aren't counted.
   * @param {string} day YYYY-MM-DD
   * @param {number} kWh
   */
  finalizeCostDay(day, kWh) {
    if (!this.priceSince || day < this.priceSince) return;
    this.costDay(day).total = kWh;
  }

  /**
   * @param {string} day YYYY-MM-DD
   * @param {number} [total] the day's energy, when already known
   * @returns {number|null} null when the day has no cost
   */
  dayCost(day, total) {
    const entry = this.costDays[day];
    if (!entry) return null;
    const kWh = total ?? entry.total ?? Math.max(this.energyEstimates[day] || 0, entry.kWh);
    // The average price of the live readings; the latest price when they used no energy.
    const price = entry.kWh > 0 ? entry.cost / entry.kWh : entry.price;
    return kWh * price;
  }

  /**
   * Cost today, yesterday and this month. Does nothing until a price has been set.
   * @param {string} [today] YYYY-MM-DD in the device's time zone
   */
  async updateCost(today = dateInZone(new Date(), this.deviceTimezone)) {
    if (!this.priceSince) return;
    this.costDay(today);

    const month = today.slice(0, 7);
    const yesterday = shiftDate(today, -1);
    for (const day of Object.keys(this.costDays)) {
      if (day !== yesterday && !day.startsWith(month)) delete this.costDays[day];
    }

    const monthCost = Object.keys(this.costDays)
      .filter((day) => day.startsWith(month))
      .reduce((total, day) => total + this.dayCost(day), 0);
    const past = this.dayCost(yesterday);

    await this.setCostValue('melpump_cost_today', round(this.dayCost(today), 2));
    await this.setCostValue('melpump_cost_yesterday', past === null ? null : round(past, 2));
    await this.setCostValue('melpump_cost_this_month', round(monthCost, 2));
  }

  /**
   * Also writes null, so yesterday's cost doesn't stay when it isn't known.
   * @param {string} capability
   * @param {number|null} value
   */
  async setCostValue(capability, value) {
    if (!this.hasCapability(capability) || this.getCapabilityValue(capability) === value) return;
    await this.setCapabilityValue(capability, value).catch(this.error);
  }

}

module.exports = HeatPumpCost;
