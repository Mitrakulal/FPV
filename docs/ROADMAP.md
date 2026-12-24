# Roadmap

FPV Rig is a working local simulator, not a finished product. This page tracks what is done,
what is being tuned, and what comes next.

## Status

| Phase | Scope | Status |
|---|---|---|
| 0 | Skeleton, static server, USB tunnel, latency HUD | Complete |
| 1 | Phone transmitter, throttle hold, arm, failsafe, persisted settings | Complete |
| 2 | Flight model, airfield, cameras, crash and restart | Complete |
| 3 | Feel tuning with a real pilot; air mode; in-sim tuning panel | Air mode + panel done (v0.4 Feel); pilot tuning ongoing |
| 4 | Indoor start-to-finish training course, portal progress, ramps | Complete |
| 5 | Visual, audio and performance polish, OSD refinements | In progress |
| 6 | Optional virtual-gamepad bridge for third-party sims | Exploratory |
| 7 | Native Windows launcher, portable ZIP, per-user installer | Complete |

## Next up

1. **Feel validation with a real pilot.** Air mode, Actual-style rates, wind/gusts, ground
   effect, vortex ring state and battery drain landed in v0.4 Feel with a persisted tuning
   panel (`T`). What remains is tuning the defaults against a pilot who flies a real
   5-inch quad.
2. **USB RC radio / gamepad mapping.** Gamepads and RC dongles already fly the sim; add a
   channel-mapping/calibration step (deadband, expo, endpoints) while keeping the phone as
   the zero-hardware fallback.
3. **Training records.** Add a silent flight trail, session debrief and export suitable for
   instructor review. This is also the prerequisite for serious RPTO/DGCA training claims.
4. **Route and map polish.** Alternate indoor routes, more park street detail and stronger
   start-menu previews for both worlds.
5. **Visual polish.** Near-field asphalt detail, runway and gate scale, distant grass,
   warehouse materials, tyre walls and pallet stacks.
6. **Camera polish.** A cleaner analog mode and more camera options. The synthesised audio
   engine is in place, with persistent volume and mute.

## Current limitations

- No lap timer, ghost or session statistics; the indoor course is a linear, untimed run with
  portal progress.
- Wind is a uniform air mass with gusts; there is no building-wake turbulence yet, and the
  windsock does not move with it.
- Sound is synthesised rather than sampled, and positional audio is limited to per-motor
  panning.
- The native launcher and installer target Windows. The server and browser app remain
  platform-neutral.
- The Windows installer is unsigned and has no auto-update.
- No multiplayer, cloud hosting or native mobile app.
- The maps and props are static; colliders are boxes and analytic ramp/platform surfaces,
  not triangle meshes.

## Explicit non-goals

- Controlling a real aircraft or flight controller.
- Replacing a full commercial simulator.
- Accounts, telemetry, cloud saves or an online leaderboard.
- Lap timing, splits, ghosts or medals; the indoor map is a training line, not a time trial.
- A mobile-only experience; the laptop renders the world.
- A native phone app or Play Store distribution.

## How to contribute feedback

The useful feedback is qualitative and specific: which maneuver felt wrong, from what
attitude and throttle, and whether the problem was the start of the movement, the rate, or
the stop. Reproducible observations are worth more than a single "feels floaty" rating.
