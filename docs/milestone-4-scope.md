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
