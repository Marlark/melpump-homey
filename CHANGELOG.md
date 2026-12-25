# Changelog

All notable changes to MelPump for Homey are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the app uses
[Semantic Versioning](https://semver.org/). The short texts shown in the Homey App Store are in
`.homeychangelog.json`.

## [Unreleased]

### Added

- Energy signature: electricity for heating per degree day over the last 7 days.
- Heating season (September to May): energy and SCOP this season and last season, and the change
  for the same months.
- Device setting *Morning summary in the timeline* (off by default).
- A new API token can be given to all heat pumps at once on the app settings page.

### Changed

- Fewer values are kept in Insights: month and year totals, cost this month, the comparisons with a
  year before, heat produced per type yesterday and heater minutes yesterday are shown on the
  device only.

## [1.5.0] - 2026-12-24

### Added

- Last month's energy and COP compared with the same month a year before, also in the monthly
  report.
- *Fetch now* button on the app settings page.
- Flow actions *Read yesterday's statistics* and *Read the status*, which give their values as
  tags.
- Flow trigger *MelPump accepted a change from a Flow*.
- `npm run release` raises the version for developers.
- Flow action *Start learning the normal COP over*, for use after a lasting change such as a new
  heat curve.
- Device setting *Monthly report in the timeline* (off by default): last month's energy, heat and
  COP, compared with the month before, with the share of saving and solar mode.
- Pairing warns when the token can only read or the MelPump subscription is not active.

### Changed

- With the one minute interval, a compressor start counts when two readings in a row show the
  compressor running, so short start attempts are not counted. *Compressor started* therefore fires
  about a minute later.

## [1.4.1] - 2026-12-22

### Fixed

- The solar widget showed the hours in solar mode today as minutes.
- Values for today, yesterday and this month could keep the figure of an earlier day or month
  when there was no new one, for example the average compressor run after midnight.
- *Heater on for a long time* and the run time of *Compressor stopped* counted the time without
  readings, for example while the heat pump was offline.
- The quiet and holiday switches lost their value when switched on again in the device settings.
- A web page from melpump.com (for example during maintenance) was read as "no data", which could
  leave a day out of the energy meter.
- Alarms are now also checked while the heat pump is offline. Before, the *device offline* alarm
  came only when the heat pump was back, and was lost if the outage passed midnight.
- The dashed line in the efficiency widget showed yesterday's COP without saving and solar mode.
  It now shows the normal heating COP for the outdoor temperature, with a text that says so. The
  line appears after the next day's figures.

## [1.4.0] - 2026-12-20

### Added

- Flow action *Turn on quiet mode until a time*: the app switches quiet mode off again, for example
  in the morning.
- Seven new dashboard widgets: *MelPump cost*, *zones* (with − / + for the target temperature),
  *control* (Home / Away, saving mode, quiet mode, end holiday mode), *efficiency* (COP against normal and a
  14-day chart), *health* (flow, Delta T, defrosts, legionella and service dates), *alarms* (with
  *Acknowledge all*) and *solar* (solar mode and a 1-hour force). Quiet and holiday mode show what
  was last set from Homey, because MelPump does not report them.
- New Flow triggers for early signs of trouble: *Flow rate has been too low* and *Delta T outside range*
  (both for a number of minutes, counted only while the compressor runs and there is no defrost),
  *Number of defrosts today reaches*, *Defrost time today reaches* and *No legionella run for a
  number of days*. New condition *Flow rate is below*.
- Setting *Notify when no legionella run for … days* (0 = off).
- Service reminders: dates and intervals for service and filter cleaning (new settings group), the
  trigger *Service or filter cleaning is due*, a timeline notification and the action
  *Mark service done today*. The app makes no requests to MelPump for this.
- New capabilities *Immersion heater yesterday* and *Booster heater yesterday* (minutes), shown with the
  other run statistics. MelPump only reports if a heater is on or off, so this is time, not energy.
- Dashboard widget *MelPump status*: a bar chart of the energy used each day, for the last 7 or 30 days
  (new setting *Show the last days*). The history starts when the app is updated and fills one day at
  a time; it costs no extra requests.
- Dashboard widget *MelPump status*: tap the red alarm row to see the latest five alarms with their time.
- New dashboard widget *MelPump hot water*: tank temperature with a bar to the target, what the hot
  water is doing, the last legionella run and a *Boost hot water* button (60 minutes, ended earlier
  when the water is ready).
- Setting *How often to read live values* (every minute, 2 or 5 minutes) for those who share the
  limit of 100 requests per hour with other systems. Every minute is still the default.

### Changed

- Alarm types are shown in the language of the Homey (for example in the alarm trigger, the
  notification, the diagnostics and the widget). MelPump's own message stays as the detail.
- Both widgets read again at once when they are seen again after the phone has slept, instead of
  showing old values until the next refresh.
- An energy or alarm check that has no request budget left is tried again at the next poll, not
  an hour later, so yesterday's statistics, cost and COP are not delayed.
- The app settings page now has a dark mode: it follows the device's light or dark setting
  (before, it was a white page also in dark mode).
- The app images are about 75 % smaller (the app is 1.7 MB instead of 3.9 MB).

## [1.3.0] - 2026-12-09

### Added

- Change history on the app settings page and in the diagnostics: every change the app sends to
  MelPump with its content and outcome, and every new zone mode MelPump reports. The latest 100 per
  heat pump, kept across restarts.
- Electricity cost: the new Flow action *Set the electricity price* takes the price per kWh (for
  example from Tibber, Nord Pool or Homey Energy). The device then shows the price and the cost
  today, yesterday and this month, counted from the first price. No extra API requests.
- Trigger *Yesterday's statistics are ready*: energy, heat, COP, compressor starts and hours,
  outdoor temperature and cost, once a day when MelPump has the final figures.
- Flow action *Raise or lower the room temperature for a while*: the app sets the temperature back
  afterwards, also after a restart.
- Triggers *The heat pump lost its connection* and *is online again*, each with its own number of
  minutes.
- Trigger *Heating COP was lower than normal* and the value *Heating COP compared with normal*: the
  app learns the usual heating COP per 2 °C of outdoor temperature. It needs 7 days at a
  temperature before it can compare.

### Changed

- App Store review feedback: the app icon is now the MelPump logo (it was the same as the device
  icon), and the heat pump image is a photo of a Mitsubishi Ecodan outdoor unit on a white
  background.

## [1.2.1] - 2026-11-26

### Changed

- App Store listing: a new one-line description, a photo as the app image, store texts without setup
  instructions, and widget previews drawn as simple shapes.

## [1.2.0] - 2026-11-22

### Added

- App settings page (Apps → MelPump → Configure app): the status of every heat pump, whether its
  token works, requests and errors, functions that end automatically, the latest alarms and log
  lines, and a diagnostics text to copy into a bug report. The API token is never shown.
- Alarm history: MelPump only lists today's alarms, so the app keeps its own for 90 days.
- New value: MelPump alarms in the last 7 days.

### Fixed

- An unexpected answer from melpump.com, such as a maintenance page, no longer removes zone 2 or the
  cooling and thermostat values (which lost their Insights history and broke their Flows).
- Last month's figures and the year total no longer stay too low when the month was counted before
  MelPump published its last day. Months stored by earlier versions are fetched again once.
- Power, heat output, compressor and heater values are cleared while the heat pump is offline or
  MelPump has no data, so Homey Energy no longer counts the last power.
- Alarms in the last minutes of the day are no longer missed.
- The "subscription is not active" warning goes as soon as the subscription is renewed, instead of
  up to 6 hours later.
- "Room temperature deviates" fires once with a wait of 180 minutes (it never fired at 180, and
  fired every minute just below).
- "Compressor started N times within an hour" no longer fires at every start while the compressor
  keeps that rate; at most once an hour.
- "Force solar mode until a time" ends at that time also when the clocks change for daylight saving.
- "Holiday until" is no longer empty after hiding and showing the switches.
- A widget whose heat pump was removed asks to choose another one, instead of showing a different
  heat pump.

### Development

- The device code is split by topic over `drivers/heatpump/lib/`.
- ESLint, Node 22 (`.nvmrc`), test coverage limits, and CI on the current GitHub actions.
- The tests run against a stand-in for Homey that checks Flow cards, tokens, capability values and
  translations, and cover every Flow card, pairing and repair.

## [1.1.1] - 2026-11-04

### Changed

- **Breaking:** the app id is now `io.github.marlark.melpump` instead of `com.melpump.homey`, so the
  unofficial app no longer looks like it comes from MelPump. Remove the old app, install this version
  and pair your heat pumps again.
- Homepage, support, bugs and source links point to the GitHub repository.

### Fixed

- Pairing and repair finish right away instead of waiting for the first poll.
- Repairing a heat pump also updates other heat pumps that use the same token.
- A failed zone 2 change no longer counts as a failed poll.
- A hot water boost or holiday mode that can't be switched off at its end time is retried up to
  5 times, and then you get a notification.

## [1.1.0] - 2026-11-02

### Added

- Widget: today's figures, a 24-hour power graph, hot water progress, warnings and alarms, data age,
  a compact layout and optional quick buttons, with instant updates.

### Changed

- Changes made from Homey show up within about 20 seconds.
- Temperature sliders send only the final value.
- Fewer requests while MelPump can't be reached.
- Lower memory use.

## [1.0.0]

### Added

- First release: live temperatures, COP and power, Homey Energy, saving / solar / night mode
  statistics, alarms, a dashboard widget and Flow cards to control the heat pump through MelPump,
  in English, Dutch, Swedish, German, Danish and Norwegian.

[1.4.0]: https://github.com/Marlark/melpump-homey/compare/001a0c8...HEAD
[1.3.0]: https://github.com/Marlark/melpump-homey/compare/5d7f172...001a0c8
[1.2.1]: https://github.com/Marlark/melpump-homey/compare/91f1b54...5d7f172
[1.2.0]: https://github.com/Marlark/melpump-homey/compare/16f20a5...91f1b54
[1.1.1]: https://github.com/Marlark/melpump-homey/compare/5bccdc8...16f20a5
[1.1.0]: https://github.com/Marlark/melpump-homey/commit/5bccdc8
