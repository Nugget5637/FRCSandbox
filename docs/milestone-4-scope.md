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

## Coordination

- Heavily rewrites `apps/client/` and the robot model in `packages/sim/`. Whoever builds this owns the client and robot/engine code until it merges. Safe in parallel: CAD pipeline (M7, `tools/cad/`), manual assist (M8, `tools/manual-assist/`), part-data authoring.
- Milestone 6 (app shell) depends on this and must come after.
- Not a clean fire-and-review delegation: feel-heavy, wants live iteration.
