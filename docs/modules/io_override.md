# IO overrides ("Force" / "Clear AUTO")

Entities → Manual Override lets an engineer/admin force an IO value temporarily or permanently
and later release it with **Clear (AUTO)**. The override lives in the automation engine
(`io_runtime_overrides`) and is independent of module-level manual states.

## Invariants

1. **Clear / expiry restores the output immediately.** Releasing an override on an output
   (relay/DO/AO/dimmer) must not leave the physical output on the forced value until the next
   tick or sensor update.
2. **Automation wins when it owns the IO.** If an active (not paused) automation instance maps
   the IO, clearing the override re-evaluates it immediately so time/schedule/sensor logic
   drives the output to its current automatic target (ON or OFF / 0–100%).
3. **Unowned outputs fail safe.** If no active automation instance maps the output, clearing
   the override drives it to the automatic default: `OFF` for relay/DO/digital outputs, `0`
   for AO/dimmer outputs.
4. **Stale command caches never block restoration.** The restore command bypasses the
   last-sent/MQTT-state dedupe once so a recently forced state cannot suppress the return to
   AUTO.
5. **Timed expiry uses the same path.** When a timed override expires (tick or override poll),
   it is cleared and restored exactly like Clear (AUTO).
6. **Input overrides stay virtual.** Clearing an input/state override only removes the
   virtual value and re-evaluates automations; no device command is sent for read-only inputs.
7. **AUTO does not mean "always OFF".** If the current automation/schedule target is ON, a
   cleared override ends with the output ON.

## Implementation

- `src/automation/engine.js`
  - `setIOOverride(io_id, { active: false })` → `_restoreClearedIOOverrides([io_id], 'Override cleared')`
  - `pruneExpiredIOOverrides()` → `_restoreClearedIOOverrides(expiredIds, 'Override expired')`
  - `_restoreClearedIOOverrides` clears `_lastSentState` for the IO, evaluates all unpaused
    instances with forced publish for controlled outputs, and sends OFF/0 for unowned outputs.
- `public/entities.js` → `clearOverride()` calls `PATCH /api/io/:id/override` with
  `{ value: '', active: false }`.
- `src/api/io_routes.js` forwards the clear request to `engine.setIOOverride`.

## Tests

- `tests/unit/engine.override-restore.test.js`
  - unowned relay override → Clear (AUTO) publishes OFF immediately even with stale OFF cache
  - unowned AO override → Clear (AUTO) publishes 0
  - scheduled-light output outside schedule → Clear (AUTO) publishes OFF
  - scheduled-light output inside schedule → Clear (AUTO) publishes ON
  - timed override expiry → same immediate restore on prune
