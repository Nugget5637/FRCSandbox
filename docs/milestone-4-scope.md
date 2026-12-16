# Milestone 4 scope: 3D bot creator

A free-placement (Trailmakers-style) 3D builder where players assemble a robot from a data catalog of parts, tag functional groups by role, and drive the result. One creator must serve any game mode. This is the largest, most feel-dependent milestone; build it in reviewable stages, not one push.

## Decisions (from owner discussion, 2026-11)

### Level 1 building, not Level 2

- **Level 1 (build this):** parts define the robot's structure, look, weight, and footprint. Function comes from tagging a group of parts with a role. Unique frames are just unique arrangements of parts.
- **Level 2 (do NOT build):** simulating a mechanism the player built from raw plates and shafts as a real working linkage (a four-bar that lifts because of how it's pinned). This is a CAD/mechanism simulator: unstable, slow, out of scope. Function always comes from a tagged role, never deduced from geometry.

### Role tagging, not auto-detection

- Fully automatic detection of what a group of parts "is" (hopper vs climber vs end effector from geometry alone) is NOT feasible reliably and must not be attempted.
- The player places parts, groups them, and **tags the group's role** (intake, hopper, indexer, shooter, placer/end-effector, climber). The game simulates that role. One-click tag, not a form.
- Optional later polish: the game _suggests_ a role from a few simple geometric rules and the player confirms. A hint, never a decision. Build only after manual tagging works.

### Free 3D placement (Option B)

- Place parts on a 3D grid, snap, rotate (24 right-angle orientations), mirror. Ghost preview that turns red when invalid.
- Place **pre-made detailed parts**, not individual panels assembled into parts. Hollow parts (hoppers) have interior space to hold other modules.

### Starter robot: a bare drivebase

- The starter robot (the "Load starter" button and the client's initial spec) is a **bare drivebase**: four swerve modules at the corners of a ~0.55 m square, bridged by a single flat "belly pan" resized to span the square. The pan's footprint overlaps all four modules, so the drivetrain connectivity flood-fill keeps every part. Nothing else is placed, giving the player a clean, legal-to-drive base to build on.

### Hollow parts are containers (interior placement)

- A **hollow hopper is a container**: it exposes its own interior volume, and the player places small modules (indexer, roller intake, etc.) INTO interior cells nested inside the hopper. Interior parts have their own stacking and collision WITHIN the hopper and are drawn sitting inside the open-topped, translucent hopper.
- A contained module connects to the robot **through its hopper**, not by chassis face-adjacency: it counts as connected if (and only if) its hopper is connected. It is never flagged floating or as overlapping the hopper it lives in.
- Contained modules contribute to compilation (role, mass, current draw, capacity/feed) exactly once and do **not** expand the robot's outer bounding box beyond the hopper. A resized hopper's volume-scaled capacity combines with a contained indexer's capacity.
- **Containment data model (chosen):** an optional `parentIndex` on each placement (plus a reused `cell`). When `parentIndex` is set, the placement lives inside `placements[parentIndex]` and its `cell` is read in the hopper's **local interior frame** (floor corner origin, same CELL_SIZE units). Placements stay **flat** (no nested `contents[]`), so existing flat iteration over counts/roles/limits/groups and the builder's flat `PlacedPartView[]` keep working without recursion, and containment round-trips cleanly through JSON/`loadBlueprint`.
- **Containment rules:** only a hollow part (a hopper) can be a parent; a child may not be a drivetrain, a shooter, or another hollow part; and the child must physically fit inside the parent's interior volume = footprint minus wall thickness per side (shared `HOPPER_WALL_FRACTION`, mirroring the builder-scene hollow mesh). Oversize children and interior sibling overlap are rejected.

### Selection model

- One active selection drives the builder. Click a palette item to **select** it; re-click the same item, press **Esc**, or **right-click** to **deselect**. The ghost preview and placement follow the selected palette part.
- With nothing selected, click a **placed part** to select it, and click a **hopper** to **enter its interior** (the banner shows the open container; drop modules into interior cells, Esc to exit). Entering a hopper is only reachable when no palette part is selected, which is why deselection matters: before deselection existed the hopper-interior flow could not be reached.

### Undo/redo and standard Ctrl commands

- The builder keeps an **undo/redo history** and an **internal in-memory clipboard** (not the OS clipboard). Standard shortcuts: **Ctrl+Z** undo, **Ctrl+Y** and **Ctrl+Shift+Z** redo, **Ctrl+C / Ctrl+X / Ctrl+V** copy / cut / paste, **Ctrl+A** select all, and **Delete / Backspace** remove.
- Pasting a hopper **deep-copies its interior** with fresh `parentIndex` pointers, so the interior modules travel with the hopper and stay correctly linked after the paste.

### Interaction modes, camera gestures, and box-select

- The builder has explicit **interaction modes** surfaced by a SolidWorks-style **top-middle toolbar** with **Select/Place**, **Rotate**, and **Pan** toggles. The active mode decides what a left-drag on the scene does, so the player chooses between placing/selecting, rotating the held part, and panning the view without fighting the camera.
- **Camera gestures** are split off the left button so left-drag stays free for building: **right-drag orbits**, **Alt+right-drag** orbits with the orbit **constrained** to a single axis, and **middle-drag pans**. Right-click no longer deselects (deselection is Esc or re-clicking the palette item), which frees the right button for orbit.
- **Box-select:** in Select/Place mode a **left-drag over empty space** draws a rubber-band rectangle and selects every placed part whose screen projection falls inside it, so the player can grab and operate on several parts at once.

## Parts: an extensible data catalog, not hardcoded

Parts are data, so the list is open-ended. Anyone (owner, community, another account) adds a part by adding a catalog entry, no engine change. Ships with a starter set covering common archetypes across recent seasons (Charged Up through Rebuilt); research those from text sources (build blogs, Chief Delphi, design handbooks) to make the starter set representative. There is no database of robot mechanisms and video (e.g. Behind the Bumpers) can't be auto-ingested; new real designs are added by a human classifying them into catalog entries.

Part kinds:

- **Structure:** plates (custom polygon outline), tubes, gussets. Plus a **bent/curved plate** with adjustable bend angle and radius, for curved Lexan guides and funnels. No freeform/compound-curve sculpting.
- **COTS:** AndyMark wheels, SDS swerve modules, gearboxes, etc. (as data entries with real-ish specs).
- **Functional modules:** intake, transport/indexer, hopper, shooter, arm/elevator/wrist, gripper, climber.

## Controllable manipulators (Trailmakers-style)

- A roller/wheel manipulator can be **bound to an input** (key/button) with a spin direction, and when active it grips/feeds pieces in that direction.
- Modeled as a controllable capture/feed zone attached to the rollers, NOT raw wheel-surface-on-ball friction (unstable, slow). This gives the Trailmakers control feel reliably.
- Drivetrain wheels drive through the swerve/drivetrain model, separate from manipulator rollers.

## Scoring-element basis

A tagged module declares how it interacts with the field via interaction types the engine understands: `shoot`, `place` (coral alignment), `climb` (engage a cage/rung and hold the robot), `intake`/`feed`. The pack marks what is climbable or scoreable; the robot side plus a matching scoring hook make "align with coral" and "climbing" work. New interactions are added as needed, same pattern as REEFSCAPE's format growth.

### Intake gating and the storage indicator (gameplay side)

- **Intake-rate gating:** on the field, `tryIntake` requires a **nonzero intake rate** in addition to geometry and remaining capacity. A robot whose compiled spec has a zero intake rate (no working intake, or an intake turned down to nothing) **acquires nothing**, so **no `pieceAcquired` event is logged** for it. The event log stays honest by omission: it shows a `pieceAcquired` entry only when a robot with a working intake actually picks up a piece, and the absence of false acquisitions is how the log reflects the gate. This stops a bot with no real intake from vacuuming pieces off the floor.
- **Storage indicator:** a **bottom-left HUD indicator** shows the robot's current stored-piece state against its capacity. When the robot's **capacity is >= 3** it reads as a **running number** (pieces held out of capacity); when **capacity is <= 2** it collapses to a **green/red light** (green when there is room, red when full), since a small count is easier to read at a glance as a light than a number. It is drawn on the existing 2D HUD canvas overlay alongside the other readouts.

## Stats panel (from owner's reference image)

Derived from the tagged modules and structure, shown as bars: SPEED, ACCELERATION, PUSH, FIRE RATE, INTAKE RATE, CAPACITY, SHOOT ON MOVE. Plus module chips (e.g. B-, V2, TURRET, OUTTAKE) and the current category. Bars are red/yellow/green by how good the value is.

## Real swerve

Replaces the velocity-driven box. Per-corner swerve modules read the built robot's layout (module positions, gear ratio, motor). Brings contact-based movement (raycast wheels drive only when grounded) and force-based pushing. Waited for the creator because it needs the robot layout the creator defines.

## Build order (reviewable stages)

1. Robot blueprint data model + parts-catalog format; compile blueprint -> rigid bodies + joints, replacing the fixed RobotSpec. Keep every existing test and both packs working.
2. Starter parts catalog (structure, a few COTS, the functional modules) as data.
3. 3D grid builder: placement, orientations, snapping, ghost preview, mirror, grouping, role tagging.
4. Drivetrain + real swerve with contact-based movement.
5. Intake/transport with derived indexing timers (see below) and controllable rollers.
6. Shooter delivery (Rebuilt, Crescendo speaker).
7. Arm/elevator/wrist/gripper placement (Reefscape, Recycle Rush).
8. Climber.
9. Stats panel, live overlays (weight, center of mass, tipping, perimeter, extension), save/load/share.

## Indexing time: derived per component, not fixed, not physics

Time for a piece to travel intake -> ready is a state machine with per-component timers **derived from each component's properties and design modifiers** (agitation, floor shape, capacity pressure, jam chance), not a fixed constant and not soft-body physics. Example: a solid-floor hopper with an active fold-in feeder (like Team 2910's Reblitz) feeds faster and steadier than a passive net hopper. The model captures the effect of a design choice the player selects, not geometry it deduces.

### Parametric indexer and its derived feed-rate optimum

The indexer is a parametric, resizable part. Resizing it scales the outer box; the tuned parameter is `spinnerRadius` (m), the size of the center spinning element. Its output feed rate is **derived by a closed-form formula**, not a rigid-body sim of a spinning wheel. The part is DATA; the throughput is a smooth curve with a single interior optimum. `indexerFeedRate({ spinnerSize, pieceSize, hopperSize })` lives in `packages/sim/src/blueprint.ts` and is pure, so it takes the sizes as inputs and is directly testable.

Reasoning (the physics the formula encodes):

- Output rate is roughly `(spinner surface speed) / (piece pitch)` times a singulation efficiency. With a bounded rim speed, a bigger spinner spins slower, so it completes fewer cycles per second; a spinner too small cannot present a full piece-diameter of grip arc to reliably singulate one piece at a time.
- Two competing factors, with `r` the spinner radius and `d` the piece diameter:
  - `grip(r) = r^2 / (r^2 + (GRIP_K * d)^2)` rises from 0 toward 1, so a spinner too small to grip and separate one piece is penalized.
  - `cycles(r) = 1 / (1 + (r / (CYCLE_K * d))^2)` falls toward 0, so a spinner too large (fewer revolutions per second at a bounded rim speed, and it wastes hopper feed volume) is penalized.
- `feed(r) = BASE_RATE * grip(r) * cycles(r)` is smooth, positive, rises then falls, and has one interior maximum. Maximizing `grip * cycles` over `r` gives

  `r* = sqrt(GRIP_K * CYCLE_K) * d`

  so the optimum spinner size scales **linearly** with the piece diameter: larger pieces want a larger spinner. With the shipped constants `GRIP_K = 1.0` and `CYCLE_K = 1.44`, `r* = 1.2 * d` (for example `r* ~ 0.137 m` for a 0.114 m coral, `r* ~ 0.18 m` for a 0.15 m fuel ball). `BASE_RATE = 14` sets the magnitude, giving a peak of about 4.9 pieces/sec at the optimum.

- A final hopper factor `hopper(r) = 1 / (1 + (r / hopperSize)^4)` penalizes a spinner larger than the hopper interior can hold (wasted feed volume). It stays near 1 while the spinner fits the hopper, so it does not move the optimum for a sanely sized hopper, and it only bites once the spinner approaches or exceeds the interior.

`compileBlueprint` supplies the sizes: the piece diameter is the smallest piece bounding diameter across the active pack's `pieceTypes` (falling back to `DEFAULT_PIECE_DIAMETER = 0.12 m` when no pack is available), and the hopper size is the interior of the hopper the indexer sits in (via `parentIndex`) or the indexer's own smaller horizontal side when standalone. The derived rate flows into the compiled result and the builder's FEED RATE stat bar instead of the static `props.feedRate`, which stays as the fallback for a transport part without a spinner parameter.

## New Level-1 parts and the extension-limit rule

These parts are data in the catalog, and their moves are timed state machines, not rigid-body mechanism sims. The actuation parameters are structured so the next round's control-binding layer drops onto them without an engine change; this round only stores and reads them.

### Elevator (pick-and-place)

A pick-and-place elevator carries an attached piece straight up to a setpoint and releases it there, so it reuses the existing `placer` role rather than a one-off role. Its props are the actuation the binding layer will drive (hold-to-raise or toggle-to-setpoint): `baseHeight` is the carriage rest height, `reachHeight` is the top of travel, `travelTime` is the seconds to traverse base to reach (its speed), and `placeAngle` is the release orientation. `compileBlueprint` populates an optional `spec.elevator` block from the tallest-reaching elevator, and the move is a Level-1 timed vertical carry in `simulation.ts` (no physical carriage body), commanded through the optional `RobotInput.elevator` target.

### Extendable hopper

The hollow hopper (still resizable and a container) is also extendable: it telescopes a horizontal extension out past its base footprint. `maxExtend` (m) is how far it can telescope and `extend` (m) is the current commanded amount (0 stowed, `maxExtend` fully out); the binding layer will drive `extend` from hold to extend next round. `hopperExtendedReach(part)` returns how far the extended edge reaches past the base footprint, which feeds the extension-limit check. Interior containment still works when the hopper is resized or extended: contents reflow through the builder's `reflowContainedChildren` path, kept or dropped by whether they still fit.

### Bumpers: a toggle with a grid-based gap editor (round 5)

Bumpers are a per-robot **toggle** plus an optional gap editor, not a placeable part (the round-4 `bumpers` catalog part is removed). `RobotBlueprint.bumper` carries `{ enabled, gaps }`, where each gap is `{ side, start, width }` on one of the four frame edges (north/south/east/west). When enabled, a bumper wraps the full frame perimeter in a band `bumperHeight` tall and `bumperThickness` deep on every side, and `compileBlueprint` adds `BUMPER_MASS` (~6 kg) to the robot. The **frame perimeter** is `2 * (length + width)` of the bounding box; the **bumper perimeter** is the frame perimeter grown by the bumper thickness on every side (`+ 8 * thickness`). `compileBlueprint` still exposes `framePerimeter`, `bumperPerimeter`, and `bumperThickness`, and `spec.bumperPerimeter` carries the bumper perimeter on the compiled robot.

The **gap editor** is grid-based like part placement: the player picks a gap width, then clicks a perimeter section; the click snaps to the grid and carves a gap centered on that section. Gaps let a robot run a through-bumper intake or a climb that reaches past the frame. The gaps are validated against **pack-declared bumper rules** (`maxTotalGap`, `minContinuousSegment`), with sane defaults (`DEFAULT_BUMPER_RULES`) applied per field when a pack omits them. The validator rejects a gap set that uncovers more than `maxTotalGap` total, or that leaves an interior covered stub shorter than `minContinuousSegment`.

**Part-vs-bumper collision:** a placed part may not share space with the covered bumper ring. `validateBlueprint` and the builder both reject a placement whose box intersects the ring, except where a gap is carved (a part poking through a gap is allowed). A **view transparent bumper** toggle renders the ring translucent so parts behind it stay visible. The ring geometry, the per-edge covered intervals, and the overlap test are pure exported helpers (`bumperEdgeBox`, `coveredIntervals`, `partOverlapsBumperRing`, `frameRect`, `placementWorldBox`) so they are unit-testable without a GPU. The 3D ring render, the carved gaps, the translucent mode, and the face-placed ghost can only be confirmed by a human running `npm run dev` and pressing B.

### Face-aware placement and flush stacking (round 5, FEAT-002)

The piece placer detects which face of the hovered part the cursor is on and places the new part on that face: on top (stacked), under (hung flush), or beside (attached flush to a side). A part dropped on top of the base rests directly on the real top surface with no hovering gap. See `facePlacementCell`, `faceUnderCursor`, and `restingBottomZ` in `builder-scene.ts`.

### Extension-limit rule (per pack)

Each game pack declares, in `robotRules.maxExtension`, the farthest a mechanism may reach past the bumper perimeter (REBUILT 12 in, REEFSCAPE 1 ft 6 in, matching R105). The compiled robot measures its own worst-case extension (`spec.maxExtension`) from the extendable hopper's telescope and any placer reaching out at an angle (`reachHeight * sin(placeAngle)`). `checkRobotRules` rejects a robot over the limit, and `validateBlueprint` surfaces the same problem in the robot-check panel; the builder threads the active pack's `maxExtension` to it, falling back to `DEFAULT_MAX_EXTENSION` (0.3048 m) when no pack rules are supplied. See [docs/PACK_FORMAT.md](PACK_FORMAT.md) for the field semantics.

## Coordination

- Heavily rewrites `apps/client/` and the robot model in `packages/sim/`. Whoever builds this owns the client and robot/engine code until it merges. Safe in parallel: CAD pipeline (M7, `tools/cad/`), manual assist (M8, `tools/manual-assist/`), part-data authoring.
- Milestone 6 (app shell) depends on this and must come after.
- Not a clean fire-and-review delegation: feel-heavy, wants live iteration.
