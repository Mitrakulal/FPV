# Changelog

## 0.4.0 — Feel: air mode, wind and a draining battery

- **Air mode** — armed motors idle and keep full attitude
  authority at zero throttle, with Betaflight-style mixer shifting so rotation in a dive
  does not add a thrust jump. Switching air mode off in the tuning panel restores the
  dead-stick fall.
- **Actual-style rates + throttle curve** — soft centre (220 °/s), full 800 °/s at the
  stops, rate expo, throttle expo/mid, all live in the new **TUNE panel** (`T` key or the
  TUNE button): rates, expo, camera tilt, wind, PID and air mode, persisted per laptop.
- **Wind and gusts outdoors** — a moving air mass (default 2.2 m/s, gusting) that drag
  acts against, shoves the airframe around, and is audible; the indoor hall stays calm.
  The HUD shows wind speed/direction.
- **Ground effect, vortex ring state and anisotropic drag** — extra lift in the last
  prop-diameter above a surface, thrust loss and shaking when descending into your own
  downwash with no forward speed, and a flat fall braking harder than a knife-edge dive.
- **A battery that drains** — current draw, mAh used and pack percentage on the HUD,
  resting voltage falling with charge, sag growing as the pack empties, thrust fading,
  hover throttle rising, and a flashing low-pack warning with buzzer beeps. Every restart
  is a fresh pack.

- USB gamepads and RC simulator dongles are read directly through the browser's Gamepad
  API: left stick throttle/yaw, right stick pitch/roll, A arms, B restarts. The HUD shows
  GAMEPAD when one is connected, and the keyboard remains the fallback.
- Keyboard arming works again after a phone link goes stale, instead of staying locked out
  once any phone frame has been seen.

## 0.3.1 — prop and roof fixes

- Props now spin up into a swept blur disc instead of three solid blades strobing past the
  camera: the blades fade out as RPM climbs and a textured disc fades in, so a hover reads
  as a spinning prop rather than a stick rotating in steps.
- The sawtooth factory roofs, the hangar gable and the surviving warehouse slab are solid.
  You now land on them instead of dropping through; the broken roof panels stay fly-through.
- Removed the round reflective puddles from the runway. They read as odd white discs on the
  asphalt rather than water, and the airfield is dry.

## 0.3.0 — industrial district

- FPV view now keeps the airframe in the shadow pass, so the quad casts a shadow while you
  fly it instead of disappearing from the scene completely.
- Front props sweep through the bottom corners of the FPV view as dark blur, the way a real
  camera sees them, and the lens sits above the prop plane.
- Prop blur discs no longer cast hard circular shadows, and props stop turning when the quad
  is disarmed or crashed.
- The airfield now continues past the gates into an industrial belt built by `industry.ts`:
  two fly-through factory shells with a chimney, silos and a pipe gantry; a cargo yard with
  landable container stacks, a bunded fuel farm, pump house and water tower; a downed
  airliner across the apron; a gabled hangar with a wrecked aircraft, a glazed control tower
  and a windsock; and a walled annex south of the park with a second shed, a flat workshop
  roof and a conveyor bridge.
- Those districts are merged into one geometry per material, so the whole belt costs about
  60 extra draw calls instead of the hundreds that separate meshes would have added.

## 0.2.0 — desktop package

- Added a native Windows launcher that starts the bundled server, picks a free loopback
  port, detects the phone, runs `adb reverse`, opens the transmitter page and launches
  Chrome/Edge in app mode.
- Added status, activity log, phone setup, diagnostics export, tray behaviour and automatic
  log rotation.
- Added a per-user one-click installer with Start Menu/desktop shortcuts, Apps & features
  registration and an uninstaller.
- Added a portable ZIP that bundles Node, ADB, the server and the simulator assets.
- Added automatic Android platform-tools download for clean builds, and a Windows GitHub
  Actions packaging workflow.
- Added `docs/DESKTOP.md` with deployment, troubleshooting and release checklists.
- Added the synthesised onboard audio engine from the previous milestone.

## 0.1.0

- Initial offline FPV simulator with phone-as-transmitter over USB, airfield + park and the
  indoor tesseract course.
