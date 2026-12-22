'use strict';

/*
 * Writes public/index.html of the small dashboard widgets (cost, zones, control, efficiency,
 * health, alarms, solar) from one shared base, so that the look, the update logic and the
 * buttons are the same in all of them. The status and hot water widgets are written by hand.
 *
 *   node scripts/build-widgets.js
 *
 * The files it writes are part of the app: commit them. Edit this script, not the pages.
 */

const fs = require('fs');
const path = require('path');

const CSS = `
      /* Same accent and tiles as the MelPump status widget. */
      :root {
        --mp-accent: #00876A;
        --mp-accent-soft: rgba(0, 135, 106, 0.14);
        --mp-tile: rgba(0, 0, 0, 0.035);
        --mp-hot-water: #C2417A;
        --mp-legionella: #8E5CC8;
        --mp-solar: #B8860B;
        --mp-idle: #9A9AA0;
        --mp-warning: #A86200;
        --mp-critical: #C93A32;
      }

      .homey-dark-mode {
        --mp-accent: #26A882;
        --mp-accent-soft: rgba(38, 168, 130, 0.18);
        --mp-tile: rgba(255, 255, 255, 0.05);
        --mp-solar: #E0B040;
        --mp-warning: #E0A03A;
        --mp-critical: #EF6B63;
      }

      body { margin: 0; }
      #root { display: flow-root; }
      .hidden { display: none !important; }
      .message { padding: var(--homey-su-4) 0; }

      .banner {
        display: flex;
        align-items: center;
        gap: var(--homey-su-2);
        margin-bottom: var(--homey-su-2);
        padding: var(--homey-su-2) var(--homey-su-3);
        border-radius: 10px;
        background: color-mix(in srgb, var(--mp-warning) 13%, transparent);
        color: var(--homey-text-color);
      }
      .banner > .icon { width: 16px; height: 16px; color: var(--mp-warning); }

      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--homey-su-2);
        margin-bottom: var(--homey-su-3);
      }
      .name { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }

      /* State: colored dot + words, so the state never relies on color alone. */
      .pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
        max-width: 60%;
        padding: 2px 10px 2px 8px;
        border-radius: 999px;
        background: var(--mp-tile);
        color: var(--homey-text-color);
      }
      .pill .dot { width: 8px; height: 8px; flex: none; border-radius: 50%; background: var(--mp-state, var(--mp-idle)); }
      .pill .text { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }

      .hero { display: flex; align-items: baseline; gap: var(--homey-su-2); }
      .big {
        font-size: 48px;
        line-height: 48px;
        font-weight: var(--homey-font-weight-bold);
        letter-spacing: -1px;
        color: var(--homey-text-color);
      }
      .unit { font-size: var(--homey-font-size-large); font-weight: var(--homey-font-weight-regular); color: var(--homey-text-color-light); }
      .label { margin-top: var(--homey-su-1); color: var(--homey-text-color-light); }
      .muted { color: var(--homey-text-color-light); }
      .warn { color: var(--mp-warning); }
      .accent { color: var(--mp-accent); }

      .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: var(--homey-su-2); margin-top: var(--homey-su-3); }
      .tile { padding: var(--homey-su-2) var(--homey-su-3); border-radius: 12px; background: var(--mp-tile); }
      .tile .value { font-size: var(--homey-font-size-large); font-weight: var(--homey-font-weight-bold); color: var(--homey-text-color); }
      .tile .title { color: var(--homey-text-color-light); }

      .facts { display: grid; gap: 2px; margin-top: var(--homey-su-3); color: var(--homey-text-color-light); }

      .actions { display: flex; flex-wrap: wrap; gap: var(--homey-su-2); margin-top: var(--homey-su-3); }
      .actions:empty { display: none; }

      /* The first tap asks for confirmation, the second one sends. */
      .btn {
        padding: 5px 12px;
        border: 1px solid color-mix(in srgb, var(--mp-accent) 45%, transparent);
        border-radius: 999px;
        background: transparent;
        color: var(--homey-text-color);
        font: inherit;
        cursor: pointer;
      }
      .btn.confirm { border-color: var(--mp-accent); background: var(--mp-accent); color: #fff; }
      .btn.done { border-color: var(--mp-accent); }
      .btn.failed { border-color: var(--mp-critical); color: var(--mp-critical); }
      .btn:disabled { opacity: 0.6; cursor: default; }

      .age { display: flex; justify-content: flex-end; margin-top: var(--homey-su-2); color: var(--homey-text-color-light); }
      .age.stale { color: var(--mp-warning); }

      .sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
        white-space: nowrap;
      }
`;

const SPRITE = `
    <svg width="0" height="0" style="position:absolute" aria-hidden="true">
      <defs>
        <symbol id="i-warning" viewBox="0 0 24 24"><path d="M10.3 3.9L2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/></symbol>
      </defs>
    </svg>
`;

// The shared logic. A widget defines WIDGET = { render(status), pill(status), actions(status), setup() }.
const BASE_JS = `
      // Updates come from the app right after each poll (realtime event "status"); until
      // the first one arrives the widget asks every minute, then every 5 minutes as a backup.
      const REFRESH_MS = 60 * 1000;
      const BACKUP_REFRESH_MS = 5 * 60 * 1000;
      const STALE_MS = 5 * 60 * 1000;
      const CONFIRM_MS = 4000;

      let H = null;
      let settings = {};
      let lastStatus = null;
      let clockOffset = 0;
      let shownId = '';
      let ready = false;
      let lastHeight = 0;
      let realtimeSeen = false;
      // Button: action -> { state: confirm | working | done | failed, timer, error }
      const pending = {};

      const STATE_COLORS = {
        tank_water: '--mp-hot-water', heating: '--mp-accent', cooling: '--mp-accent',
        defrost: '--mp-warning', legionella: '--mp-legionella',
      };

      function t(key, tokens) {
        let text = H.__(key, tokens) || key;
        for (const [name, value] of Object.entries(tokens || {})) {
          text = text.split('__' + name + '__').join(String(value));
        }
        return text;
      }

      function clock(time) {
        const d = new Date(time);
        return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      }

      function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
      }

      function number(value, decimals) {
        return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(decimals) : '-';
      }

      /** A big value with a smaller unit after it. */
      function bigValue(node, text, unit) {
        node.textContent = text;
        if (unit && text !== '-') node.appendChild(el('span', 'unit', ' ' + unit));
      }

      /** A tile with a value and a title. */
      function tile(value, title, className) {
        const node = el('div', 'tile');
        node.appendChild(el('div', 'value homey-text-bold' + (className ? ' ' + className : ''), value));
        node.appendChild(el('div', 'title homey-text-small', title));
        return node;
      }

      function contentHeight() {
        const style = getComputedStyle(document.body);
        const content = document.getElementById('root').getBoundingClientRect().height;
        return Math.ceil(content + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom));
      }

      function fitHeight() {
        if (!ready) return;
        const height = contentHeight();
        if (height !== lastHeight) {
          lastHeight = height;
          H.setHeight(height);
        }
      }

      function showMessage(text) {
        document.getElementById('content').classList.add('hidden');
        const message = document.getElementById('message');
        message.textContent = text;
        message.classList.remove('hidden');
      }

      function updateAge() {
        const node = document.getElementById('age');
        const at = lastStatus && lastStatus.updatedAt;
        node.classList.toggle('hidden', !at);
        if (!at) return;
        const age = Math.max(Date.now() + clockOffset - at, 0);
        const minutes = Math.floor(age / 60000);
        const stale = age > Math.max(STALE_MS, 2.5 * ((lastStatus && lastStatus.pollIntervalMs) || 0));
        node.classList.toggle('stale', stale);
        let text;
        if (stale) text = t('widget.stale', { minutes });
        else if (minutes < 1) text = t('widget.updated_now');
        else text = t('widget.updated_ago', { minutes });
        document.getElementById('ageText').textContent = text;
      }

      function refreshButtons() {
        for (const button of document.querySelectorAll('[data-action]')) {
          const p = pending[button.dataset.action];
          const state = p ? p.state : null;
          button.textContent = state ? t(\`widget.\${state}\`) : button.dataset.text;
          button.className = 'btn homey-text-small' + (state ? ' ' + state : '');
          button.disabled = state === 'working';
          button.title = p && p.error ? p.error : '';
        }
        fitHeight();
      }

      function setPending(action, state, ms, error) {
        if (pending[action]) clearTimeout(pending[action].timer);
        pending[action] = { state, error };
        if (ms) {
          pending[action].timer = setTimeout(() => {
            delete pending[action];
            refreshButtons();
          }, ms);
        }
        refreshButtons();
      }

      /** Sends an action. The reply is the new status. */
      async function sendAction(action, value) {
        const status = await H.api('POST', '/action', { device: shownId, action, value });
        if (status) show(status);
        return status;
      }

      async function runAction(action) {
        setPending(action, 'working');
        try {
          await sendAction(action);
          // The reply may have replaced the button (Boost -> Stop): don't leave "Working" behind.
          if (pending[action]) {
            clearTimeout(pending[action].timer);
            delete pending[action];
          }
          if (document.querySelector('[data-action="' + action + '"]')) setPending(action, 'done', 2000);
          else refreshButtons();
        } catch (err) {
          setPending(action, 'failed', 4000, err && err.message ? err.message : String(err));
        }
      }

      function onButton(action) {
        const p = pending[action];
        if (p && p.state === 'confirm') runAction(action);
        else if (!p) setPending(action, 'confirm', CONFIRM_MS);
      }

      /** Buttons, rebuilt only when the list changes so that a pending confirmation survives updates. */
      function renderActions(status, list) {
        const container = document.getElementById('actions');
        const key = list.join(',');
        if (container.dataset.key !== key) {
          container.dataset.key = key;
          container.textContent = '';
          for (const action of list) {
            const button = document.createElement('button');
            button.type = 'button';
            button.dataset.action = action;
            button.dataset.text = t(\`widget.action_\${action}\`);
            button.addEventListener('click', () => onButton(action));
            container.appendChild(button);
          }
        }
        refreshButtons();
      }

      /** The buttons need write access and a heat pump that answers. */
      function canWrite(status) {
        return Boolean(status.canWrite && status.available);
      }

      function render(status) {
        if (!status || status.deviceRemoved) {
          showMessage(t(status ? 'widget.device_removed' : 'widget.no_device'));
          return;
        }
        document.getElementById('message').classList.add('hidden');
        document.getElementById('content').classList.remove('hidden');
        document.getElementById('name').textContent = status.name;

        const warning = status.available ? status.warning : (status.unavailableMessage || t('widget.unavailable'));
        document.getElementById('warningBanner').classList.toggle('hidden', !warning);
        document.getElementById('warningText').textContent = warning || '';

        const pill = WIDGET.pill ? WIDGET.pill(status) : { text: status.operation || '', color: STATE_COLORS[status.operationState] };
        const state = status.available ? pill : { text: t('widget.unavailable'), color: null };
        document.getElementById('state').textContent = state.text || '';
        document.getElementById('pill').classList.toggle('hidden', !state.text);
        document.getElementById('pill').style.setProperty('--mp-state', state.color ? 'var(' + state.color + ')' : 'var(--mp-idle)');

        WIDGET.render(status);
        for (const tiles of document.querySelectorAll('.tiles')) tiles.classList.toggle('hidden', !tiles.children.length);
        renderActions(status, WIDGET.actions ? WIDGET.actions(status) : []);
        updateAge();
        fitHeight();
      }

      function show(status) {
        lastStatus = status;
        if (status) {
          shownId = status.deviceId;
          if (typeof status.serverTime === 'number') clockOffset = status.serverTime - Date.now();
        }
        render(status);
      }

      function refresh() {
        const deviceId = settings.device && settings.device.id ? settings.device.id : '';
        return H.api('GET', '/?device=' + encodeURIComponent(deviceId), {})
          .then(show)
          .catch(() => {
            // Keep showing the last values (their age turns into a warning).
            if (!lastStatus) showMessage(t('widget.error'));
          })
          .finally(() => {
            if (!ready) {
              ready = true;
              lastHeight = contentHeight();
              H.ready({ height: lastHeight });
            } else {
              fitHeight();
            }
          });
      }

      function scheduleRefresh() {
        setTimeout(() => refresh().finally(scheduleRefresh), realtimeSeen ? BACKUP_REFRESH_MS : REFRESH_MS);
      }

      function onHomeyReady(Homey) {
        H = Homey;
        settings = Homey.getSettings() || {};
        for (const node of document.querySelectorAll('[data-label]')) {
          node.textContent = t(node.dataset.label);
        }
        if (WIDGET.setup) WIDGET.setup();

        if (typeof Homey.on === 'function') {
          Homey.on('status', (status) => {
            if (!status || status.deviceId !== shownId) return;
            realtimeSeen = true;
            show(status);
          });
        }
        if (typeof ResizeObserver === 'function') {
          new ResizeObserver(() => fitHeight()).observe(document.getElementById('root'));
        }

        setInterval(updateAge, 30 * 1000);
        refresh().finally(scheduleRefresh);

        // A phone that has slept stops the timers: read at once when the widget is seen again.
        document.addEventListener('visibilitychange', () => {
          if (document.hidden || !ready) return;
          updateAge();
          refresh();
        });
      }
`;

// ---------------------------------------------------------------------------------------
// The seven widgets: extra CSS, the HTML of the body and the WIDGET object.
// ---------------------------------------------------------------------------------------

const widgets = {};

widgets.cost = {
  body: `
        <div class="hero"><div id="today" class="big">-</div></div>
        <div class="label homey-text-small" data-label="widget.cost_today"></div>
        <div id="notSet" class="facts homey-text-small hidden" data-label="widget.cost_not_set"></div>
        <div id="tiles" class="tiles"></div>
        <div id="facts" class="facts homey-text-small"></div>`,
  js: `
      const WIDGET = {
        pill(status) {
          const price = status.cost && status.cost.price;
          return { text: typeof price === 'number' ? t('widget.cost_per_kwh', { price: price.toFixed(2) }) : '', color: null };
        },
        render(status) {
          const cost = status.cost || {};
          bigValue(document.getElementById('today'), cost.set ? number(cost.today, 2) : '-');
          document.getElementById('notSet').classList.toggle('hidden', Boolean(cost.set));
          const tiles = document.getElementById('tiles');
          tiles.textContent = '';
          tiles.classList.toggle('hidden', !cost.set);
          if (cost.set) {
            tiles.appendChild(tile(number(cost.yesterday, 2), t('widget.cost_yesterday')));
            tiles.appendChild(tile(number(cost.month, 2), t('widget.cost_month')));
          }
          const facts = document.getElementById('facts');
          facts.textContent = '';
          if (cost.set) {
            if (typeof cost.energyToday === 'number') facts.appendChild(el('div', '', t('widget.cost_energy_today', { kwh: cost.energyToday.toFixed(1) })));
            if (typeof cost.energyYesterday === 'number') facts.appendChild(el('div', '', t('widget.cost_energy_yesterday', { kwh: cost.energyYesterday.toFixed(1) })));
            if (typeof cost.energyMonth === 'number') facts.appendChild(el('div', '', t('widget.cost_energy_month', { kwh: cost.energyMonth.toFixed(0) })));
          }
        },
      };`,
};

widgets.zones = {
  css: `
      .zone { padding: var(--homey-su-2) 0; }
      .zone + .zone { border-top: 1px solid color-mix(in srgb, var(--homey-text-color-light) 22%, transparent); }
      .zone-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--homey-su-2); }
      .zone-row { display: flex; align-items: center; justify-content: space-between; gap: var(--homey-su-3); margin-top: var(--homey-su-1); }
      .room { font-size: 32px; line-height: 36px; font-weight: var(--homey-font-weight-bold); color: var(--homey-text-color); }
      .stepper { display: flex; align-items: center; gap: var(--homey-su-2); }
      .step {
        width: 36px;
        height: 36px;
        padding: 0;
        border: 1px solid color-mix(in srgb, var(--mp-accent) 45%, transparent);
        border-radius: 50%;
        background: transparent;
        color: var(--homey-text-color);
        font: inherit;
        font-size: 20px;
        line-height: 1;
        cursor: pointer;
      }
      .step:disabled { opacity: 0.4; cursor: default; }
      .target-value { min-width: 64px; text-align: center; font-weight: var(--homey-font-weight-bold); color: var(--homey-text-color); }
      .target-value.changing { color: var(--mp-accent); }`,
  body: `
        <div id="zones"></div>
        <div id="facts" class="facts homey-text-small"></div>`,
  js: `
      // Taps are collected and sent once, 1.5 seconds after the last one: ten taps are one request.
      const SEND_DELAY_MS = 1500;
      const wanted = {};
      const timers = {};

      function limits() {
        const zones = lastStatus && lastStatus.zones ? lastStatus.zones : {};
        return { min: zones.min || 10, max: zones.max || 30, step: zones.step || 0.5 };
      }

      function shownTarget(zone) {
        return typeof wanted[zone.zone] === 'number' ? wanted[zone.zone] : zone.target;
      }

      let zoneError = '';
      let zoneErrorTimer = null;

      function sendTarget(zone) {
        const value = wanted[zone];
        timers[zone] = null;
        if (typeof value !== 'number') return;
        sendAction('zone' + zone + '_target', value)
          .catch((err) => {
            zoneError = err && err.message ? err.message : String(err);
            clearTimeout(zoneErrorTimer);
            zoneErrorTimer = setTimeout(() => {
              zoneError = '';
              if (lastStatus) render(lastStatus);
            }, 6000);
          })
          .finally(() => {
            // A tap made while this was being sent is a new change: keep it.
            if (wanted[zone] === value && !timers[zone]) delete wanted[zone];
            if (lastStatus) render(lastStatus);
          });
      }

      function tap(zone, direction) {
        const found = (lastStatus.zones.zones || []).find((z) => z.zone === zone);
        const { min, max, step } = limits();
        const current = shownTarget(found);
        if (typeof current !== 'number') return;
        wanted[zone] = Math.min(max, Math.max(min, Math.round((current + direction * step) * 2) / 2));
        clearTimeout(timers[zone]);
        timers[zone] = setTimeout(() => sendTarget(zone), SEND_DELAY_MS);
        render(lastStatus);
      }

      const WIDGET = {
        pill(status) {
          return { text: status.operation || '', color: STATE_COLORS[status.operationState] };
        },
        render(status) {
          const zones = (status.zones && status.zones.zones) || [];
          const { min, max } = limits();
          const buttons = settings.show_buttons !== false && canWrite(status);
          const container = document.getElementById('zones');
          container.textContent = '';
          const facts = [];
          for (const zone of zones) {
            const block = el('div', 'zone');
            const head = el('div', 'zone-head');
            const title = el('div', 'homey-text-bold', t('widget.zone', { zone: zone.zone }));
            title.appendChild(el('span', 'muted homey-text-small', ' · ' + t('widget.zone_room')));
            head.appendChild(title);
            head.appendChild(el('div', 'muted homey-text-small', t('widget.ctl_target')));
            block.appendChild(head);

            const row = el('div', 'zone-row');
            const room = el('div', 'room');
            bigValue(room, number(zone.room, 1), '°C');
            row.appendChild(room);

            const stepper = el('div', 'stepper');
            const target = shownTarget(zone);
            const down = el('button', 'step', '−');
            down.type = 'button';
            down.setAttribute('aria-label', t('widget.zone_down', { zone: zone.zone }));
            down.disabled = typeof target !== 'number' || target <= min;
            down.addEventListener('click', () => tap(zone.zone, -1));
            const value = el('div', 'target-value homey-text-regular' + (typeof wanted[zone.zone] === 'number' ? ' changing' : ''), typeof target === 'number' ? number(target, 1) + ' °C' : '-');
            const up = el('button', 'step', '+');
            up.type = 'button';
            up.setAttribute('aria-label', t('widget.zone_up', { zone: zone.zone }));
            up.disabled = typeof target !== 'number' || target >= max;
            up.addEventListener('click', () => tap(zone.zone, 1));
            if (buttons) stepper.appendChild(down);
            stepper.appendChild(value);
            if (buttons) stepper.appendChild(up);
            row.appendChild(stepper);
            block.appendChild(row);
            container.appendChild(block);
            if (zone.adjustedUntil) facts.push(t('widget.zone_temporary', { zone: zone.zone, time: clock(zone.adjustedUntil) }));
          }
          if (zoneError) facts.push(zoneError);
          document.getElementById('facts').textContent = facts.join(' · ');
        },
      };`,
};

widgets.control = {
  body: `
        <div id="chips" class="tiles"></div>
        <div id="actions" class="actions"></div>
        <div id="facts" class="facts homey-text-small"></div>`,
  actionsInBody: true,
  js: `
      const WIDGET = {
        render(status) {
          const control = status.control || {};
          const chips = document.getElementById('chips');
          chips.textContent = '';
          chips.appendChild(tile(typeof control.target === 'number' ? number(control.target, 1) + ' °C' : '-', t('widget.ctl_target')));
          chips.appendChild(tile(control.saving ? t('widget.on') : t('widget.off'), t('widget.mode_saving'), control.saving ? 'accent' : ''));
          chips.appendChild(tile(control.quiet === true ? t('widget.on') : t('widget.off'), t('widget.ctl_quiet')));
          const facts = document.getElementById('facts');
          facts.textContent = '';
          if (control.holiday === true) {
            const until = control.holidayUntil ? ' ' + t('widget.ctl_holiday_until', { time: new Date(control.holidayUntil).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) }) : '';
            facts.appendChild(el('div', '', t('widget.ctl_holiday') + until));
          }
          facts.appendChild(el('div', '', t('widget.ctl_note')));
        },
        actions(status) {
          if (!canWrite(status)) return [];
          const control = status.control || {};
          const list = [];
          if (typeof control.presets.home === 'number') list.push('preset_home');
          if (typeof control.presets.away === 'number') list.push('preset_away');
          // The button switches the Smart Energy function; the tile shows whether saving runs now.
          list.push(status.savingOn ? 'saving_off' : 'saving_on');
          list.push(control.quiet === true ? 'quiet_off' : 'quiet_on');
          if (control.holiday === true) list.push('holiday_off');
          return list;
        },
      };`,
};

widgets.efficiency = {
  css: `
      .chart-wrap { margin-top: var(--homey-su-3); }
      #copChart { display: block; width: 100%; }
      #copChart .baseline { stroke: color-mix(in srgb, var(--homey-text-color-light) 40%, transparent); stroke-width: 1; }
      #copChart .bar-fill { fill: var(--mp-accent); }
      #copChart .bar-none { stroke: color-mix(in srgb, var(--homey-text-color-light) 40%, transparent); stroke-width: 2; stroke-linecap: round; }
      #copChart .bar-hover { fill: color-mix(in srgb, var(--homey-text-color) 10%, transparent); }
      #copChart .normal { stroke: var(--mp-warning); stroke-width: 1.5; stroke-dasharray: 3 3; fill: none; }
      #copChart text { fill: var(--homey-text-color-light); font-size: 10px; }
      .readout { min-height: 1.4em; margin-top: var(--homey-su-1); color: var(--homey-text-color); }`,
  body: `
        <div class="hero"><div id="cop" class="big">-</div></div>
        <div class="label homey-text-small" data-label="widget.cop_now"></div>
        <div id="vs" class="facts homey-text-small"></div>
        <div id="tiles" class="tiles"></div>
        <div id="chartWrap" class="chart-wrap hidden">
          <div class="muted homey-text-small" data-label="widget.eff_chart"></div>
          <svg id="copChart" role="img"></svg>
          <div id="normalNote" class="muted homey-text-small hidden"></div>
          <div id="readout" class="readout homey-text-small" aria-live="polite"></div>
          <table id="copTable" class="sr-only"></table>
        </div>
        <div id="empty" class="facts homey-text-small hidden" data-label="widget.eff_collecting"></div>`,
  js: `
      const MIN_KWH_FOR_COP = 0.1;
      const DAYS = 14;

      function dayCop(entry) {
        return typeof entry.kWh === 'number' && entry.kWh >= MIN_KWH_FOR_COP && typeof entry.heat === 'number' && entry.heat > 0
          ? entry.heat / entry.kWh : null;
      }

      function dayName(day) {
        return new Date(day + 'T12:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
      }

      function svgEl(name, attributes) {
        const node = document.createElementNS('http://www.w3.org/2000/svg', name);
        for (const [key, value] of Object.entries(attributes || {})) node.setAttribute(key, value);
        return node;
      }

      function drawChart(history, normal) {
        const days = (history || []).slice(-DAYS);
        const withCop = days.filter((entry) => dayCop(entry) !== null);
        document.getElementById('chartWrap').classList.toggle('hidden', withCop.length < 2);
        document.getElementById('empty').classList.toggle('hidden', withCop.length >= 2);
        if (withCop.length < 2) return;

        const chart = document.getElementById('copChart');
        const readout = document.getElementById('readout');
        const table = document.getElementById('copTable');
        chart.textContent = '';
        table.textContent = '';
        readout.textContent = '';
        const width = Math.max(chart.clientWidth, 100);
        const AREA = 56;
        const height = AREA + 14;
        chart.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
        chart.style.height = height + 'px';
        const slot = width / days.length;
        const barWidth = Math.max(slot - 2, 2);
        const max = Math.max(...withCop.map(dayCop), typeof normal === 'number' ? normal : 0, 1) * 1.05;
        const y = (value) => AREA - 2 - (value / max) * (AREA - 6);
        chart.appendChild(svgEl('line', { class: 'baseline', x1: 0, x2: width, y1: AREA - 1, y2: AREA - 1 }));
        const hover = svgEl('rect', { class: 'bar-hover hidden', y: 0, height: AREA, rx: 3 });
        chart.appendChild(hover);
        days.forEach((entry, i) => {
          const x = i * slot + 1;
          const cop = dayCop(entry);
          const row = table.insertRow();
          row.insertCell().textContent = dayName(entry.day);
          row.insertCell().textContent = cop === null ? '-' : 'COP ' + cop.toFixed(2);
          if (cop === null) {
            chart.appendChild(svgEl('line', { class: 'bar-none', x1: x + barWidth / 2, x2: x + barWidth / 2, y1: AREA - 3, y2: AREA - 3 }));
            return;
          }
          const top = y(cop);
          const r = Math.max(Math.min(4, barWidth / 2, AREA - 1 - top), 0);
          chart.appendChild(svgEl('path', {
            class: 'bar-fill',
            d: 'M' + x + ',' + (AREA - 1) + ' V' + (top + r) + ' Q' + x + ',' + top + ' ' + (x + r) + ',' + top + ' H' + (x + barWidth - r) + ' Q' + (x + barWidth) + ',' + top + ' ' + (x + barWidth) + ',' + (top + r) + ' V' + (AREA - 1) + ' Z',
          }));
        });
        const note = document.getElementById('normalNote');
        note.classList.toggle('hidden', typeof normal !== 'number');
        note.textContent = typeof normal === 'number' ? t('widget.eff_normal', { cop: normal.toFixed(2) }) : '';
        if (typeof normal === 'number') {
          chart.appendChild(svgEl('line', { class: 'normal', x1: 0, x2: width, y1: y(normal), y2: y(normal) }));
        }
        const first = svgEl('text', { x: 0, y: height - 1, 'text-anchor': 'start' });
        first.textContent = dayName(days[0].day);
        const last = svgEl('text', { x: width, y: height - 1, 'text-anchor': 'end' });
        last.textContent = dayName(days[days.length - 1].day);
        chart.appendChild(first);
        chart.appendChild(last);
        chart.setAttribute('aria-label', t('widget.eff_chart'));

        const showDay = (event) => {
          const rect = chart.getBoundingClientRect();
          const i = Math.min(Math.max(Math.floor(((event.clientX - rect.left) / rect.width) * days.length), 0), days.length - 1);
          hover.setAttribute('x', i * slot);
          hover.setAttribute('width', slot);
          hover.classList.remove('hidden');
          const cop = dayCop(days[i]);
          readout.textContent = dayName(days[i].day) + ': ' + (cop === null ? '-' : 'COP ' + cop.toFixed(2));
        };
        const reset = () => {
          hover.classList.add('hidden');
          readout.textContent = '';
        };
        chart.onpointermove = showDay;
        chart.onpointerdown = showDay;
        chart.onpointerleave = reset;
        chart.onpointerup = reset;
      }

      const WIDGET = {
        pill(status) {
          return { text: status.operation || '', color: STATE_COLORS[status.operationState] };
        },
        render(status) {
          const eff = status.efficiency || {};
          bigValue(document.getElementById('cop'), number(eff.cop, 2));
          const vs = document.getElementById('vs');
          vs.textContent = '';
          if (typeof eff.vsNormal === 'number') {
            const percent = Math.abs(eff.vsNormal).toFixed(0);
            const line = el('div', eff.vsNormal < -10 ? 'warn' : '', eff.vsNormal < 0 ? t('widget.eff_below', { percent }) : t('widget.eff_above', { percent }));
            vs.appendChild(line);
          }
          const tiles = document.getElementById('tiles');
          tiles.textContent = '';
          const today = status.today || {};
          tiles.appendChild(tile(number(today.cop, 2), t('widget.today')));
          tiles.appendChild(tile(number(eff.yesterday, 2), t('widget.cop_yesterday')));
          if (typeof eff.month === 'number') tiles.appendChild(tile(number(eff.month, 2), t('widget.eff_month')));
          if (typeof eff.scop30 === 'number') tiles.appendChild(tile(number(eff.scop30, 2), t('widget.eff_scop')));
          drawChart(status.history, eff.normal);
        },
      };`,
};

widgets.health = {
  body: `
        <div id="tiles" class="tiles"></div>
        <div id="facts" class="facts homey-text-small"></div>`,
  js: `
      function dueText(date, today) {
        if (!date) return { text: t('widget.health_not_set'), warn: false };
        return date <= today
          ? { text: t('widget.health_overdue', { date }), warn: true }
          : { text: t('widget.health_due', { date }), warn: false };
      }

      const WIDGET = {
        render(status) {
          const health = status.health || {};
          const tiles = document.getElementById('tiles');
          tiles.textContent = '';
          tiles.appendChild(tile(typeof health.flowRate === 'number' ? number(health.flowRate, 1) + ' l/min' : '-', t('widget.health_flow')));
          tiles.appendChild(tile(typeof health.deltaT === 'number' ? number(health.deltaT, 1) + ' °C' : '-', t('widget.health_delta')));
          tiles.appendChild(tile(typeof health.defrosts === 'number' ? String(health.defrosts) : '-', t('widget.health_defrosts')));
          tiles.appendChild(tile(typeof health.defrostMinutes === 'number' ? health.defrostMinutes + ' min' : '-', t('widget.health_defrost_min')));
          const days = health.legionellaDays;
          let legionella = '-';
          if (typeof days === 'number') legionella = days === 0 ? t('widget.health_legionella_today') : t('widget.health_legionella_days', { days });
          tiles.appendChild(tile(legionella, t('widget.health_legionella')));
          if (typeof health.immersionMinutes === 'number' || typeof health.boosterMinutes === 'number') {
            tiles.appendChild(tile((health.immersionMinutes || 0) + ' / ' + (health.boosterMinutes || 0) + ' min', t('widget.health_heaters')));
          }

          const facts = document.getElementById('facts');
          facts.textContent = '';
          for (const [key, date] of [['widget.health_service', health.service], ['widget.health_filter', health.filter]]) {
            const due = dueText(date, health.today);
            facts.appendChild(el('div', due.warn ? 'warn' : '', t(key) + ': ' + due.text));
          }
        },
      };`,
};

widgets.alarms = {
  css: `
      .alarm-list { display: grid; gap: var(--homey-su-2); margin: 0; padding: 0; list-style: none; }
      .alarm-list li { display: grid; grid-template-columns: auto 1fr; gap: var(--homey-su-2); }
      .alarm-time { color: var(--homey-text-color-light); white-space: nowrap; }
      .alarm-text { color: var(--homey-text-color); overflow-wrap: anywhere; }
      .alarm-list li.acknowledged .alarm-text { color: var(--homey-text-color-light); }`,
  body: `
        <div class="hero"><div id="count" class="big">0</div></div>
        <div id="countLabel" class="label homey-text-small"></div>
        <div id="list" class="facts"></div>
        <div id="actions" class="actions"></div>`,
  js: `
      const WIDGET = {
        pill(status) {
          const count = status.alarms && status.alarms.unacknowledged;
          return count > 0
            ? { text: t('widget.alarms_unacknowledged', { count }), color: '--mp-critical' }
            : { text: t('widget.alarms_none'), color: '--mp-accent' };
        },
        render(status) {
          const alarms = status.alarms || {};
          const count = typeof alarms.unacknowledged === 'number' ? alarms.unacknowledged : 0;
          const big = document.getElementById('count');
          big.textContent = String(count);
          big.style.color = count > 0 ? 'var(--mp-critical)' : '';
          document.getElementById('countLabel').textContent = t('widget.alarms_unacknowledged', { count });
          const list = document.getElementById('list');
          list.textContent = '';
          const recent = alarms.recent || [];
          if (!recent.length) {
            list.appendChild(el('div', 'muted homey-text-small', t('widget.alarms_none')));
            return;
          }
          list.appendChild(el('div', 'muted homey-text-small', t('widget.alarms_latest')));
          const ul = el('ul', 'alarm-list homey-text-small');
          for (const alarm of recent) {
            const li = el('li', alarm.acknowledged ? 'acknowledged' : '');
            li.appendChild(el('span', 'alarm-time', alarm.time));
            li.appendChild(el('span', 'alarm-text', alarm.text + (alarm.acknowledged ? ' (' + t('widget.alarm_acknowledged') + ')' : '')));
            ul.appendChild(li);
          }
          list.appendChild(ul);
        },
        actions(status) {
          const count = status.alarms && status.alarms.unacknowledged;
          return settings.button_ack !== false && canWrite(status) && count > 0 ? ['acknowledge_alarms'] : [];
        },
      };`,
};

widgets.solar = {
  body: `
        <div id="none" class="message homey-text-regular hidden" data-label="widget.solar_none"></div>
        <div id="solar">
          <div class="hero"><div id="stateText" class="big" style="font-size:28px;line-height:32px"></div></div>
          <div id="forced" class="label homey-text-small"></div>
          <div id="tiles" class="tiles"></div>
        </div>
        <div id="actions" class="actions"></div>`,
  js: `
      const WIDGET = {
        pill(status) {
          const solar = status.solar || {};
          return solar.present ? { text: solar.active ? t('widget.solar_active') : t('widget.solar_inactive'), color: solar.active ? '--mp-solar' : null } : { text: '', color: null };
        },
        render(status) {
          const solar = status.solar || {};
          document.getElementById('none').classList.toggle('hidden', Boolean(solar.present));
          document.getElementById('solar').classList.toggle('hidden', !solar.present);
          if (!solar.present) return;
          document.getElementById('stateText').textContent = solar.active ? t('widget.solar_active') : t('widget.solar_inactive');
          document.getElementById('forced').textContent = solar.forcedUntil ? t('widget.solar_forced_until', { time: clock(solar.forcedUntil) }) : '';
          const tiles = document.getElementById('tiles');
          tiles.textContent = '';
          if (typeof solar.energyToday === 'number') tiles.appendChild(tile(number(solar.energyToday, 1) + ' kWh', t('widget.solar_energy_today')));
          if (typeof solar.timeToday === 'number') tiles.appendChild(tile(number(solar.timeToday, 1) + ' h', t('widget.solar_time_today')));
          if (typeof solar.shareYesterday === 'number') tiles.appendChild(tile(number(solar.shareYesterday, 0) + ' %', t('widget.solar_share')));
        },
        actions(status) {
          const solar = status.solar || {};
          if (settings.button_solar === false || !solar.present || !canWrite(status)) return [];
          return solar.forcedUntil ? ['solar_clear'] : ['solar_1h'];
        },
      };`,
};

function page(id, widget) {
  const bodyHasActions = widget.body.includes('id="actions"');
  return `<html>
  <head>
    <style>${CSS}${widget.css || ''}
    </style>
  </head>

  <body class="homey-widget">${SPRITE}
    <div id="root">
      <div id="message" class="message homey-text-regular homey-text-align-center hidden"></div>

      <div id="content" class="hidden">
        <div id="warningBanner" class="banner homey-text-small hidden" role="status">
          <svg class="icon" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><use href="#i-warning"/></svg>
          <div id="warningText"></div>
        </div>

        <div class="header">
          <div id="name" class="name homey-text-bold"></div>
          <div id="pill" class="pill homey-text-small"><span class="dot"></span><span id="state" class="text"></span></div>
        </div>
${widget.body}${bodyHasActions ? '' : '\n        <div id="actions" class="actions"></div>'}
        <div id="age" class="age homey-text-small hidden"><span id="ageText"></span></div>
      </div>
    </div>

    <script type="text/javascript">
      // Written by scripts/build-widgets.js: change that script, not this file.
${widget.js}
${BASE_JS}
    </script>
  </body>
</html>
`;
}

for (const [id, widget] of Object.entries(widgets)) {
  const target = path.join(__dirname, '..', 'widgets', id, 'public', 'index.html');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, page(id, widget));
  console.log(`widgets/${id}/public/index.html`);
}
