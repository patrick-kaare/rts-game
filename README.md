# Shape RTS

A small Command & Conquer–style RTS in the browser: grid map, base building, harvesting, fog of war, and AI opponents. Up to 10 players, human or AI, free-for-all or in teams, offline or online. Everything is drawn with simple shapes.

```
npm install
npm run dev      # http://localhost:5173  (add ?seed=123 to jump into an offline 1v1 on that map with default rules)
npm run server   # game server for online play, ws://localhost:8787/ws (proxied by the dev server at /ws)
npm test         # simulation, map and network tests, including determinism checks
npm run build
```

## Starting a game
**New game** opens a lobby with 10 slots and the match rules. Set each slot to AI, Closed or Open, then press **Start**.

- **Rules**: map (preset, seed and symmetry, see Maps below), starting credits, fog of war (fog, map revealed, or no fog), map size (Auto picks one from the player count; sizes too small for the players are bumped up), terrain (see below), ore (see Ore below), starting units and how harsh low power is (see Low power below) and how harvesters behave (see Harvesters below). The host's last choice is remembered.
- **Teams**: each player or AI can be put on Team 1–5, or left with no team to play alone. The host can set every team; anyone else can change only their own. Teams are fixed once the match starts. Allies share vision, can't attack each other, and can build next to each other's buildings. A player is out once they have no buildings left, and the match ends when everyone still in it is on the same team. Start positions follow the slot order, so allies don't necessarily start next to each other.
- As long as every slot is AI or Closed, the game runs entirely in the browser and no server is needed.
- Setting a slot to **Open** moves the lobby to the game server (run both `npm run dev` and `npm run server`). You get a 4-letter code and an invite link; others use **Join** with the code or open the link. Open slots nobody joined are left out when the game starts.
- **Spectating**: **Watch** (next to Join, with the same code or invite link) watches a game without taking a slot, in the lobby or after the match has started; up to 20 people can watch. The host can also press **Spectate** on their own slot to watch instead of play, which works offline too for an AI-only match. Spectators see the whole map with no fog, or switch to one player's view (their fog, credits, power and build queues, read-only) with the **View** picker, by clicking a player in the list, or with **0** (whole map) and **1–9**. In the whole map view the player list shows everyone's credits and power.
- **Ready check** (online): everyone except the host presses **Ready** to say they agree to the rules. The host can only start once they have, and changing the rules or a player's handicap, or dropping out of the lobby, takes the ready flags back.
- **Handicap**: the host can give any player or AI -40% to +40% (in steps of 20) of starting credits, build speed and harvest income, on top of an AI's difficulty. **Auto teams** splits the players into two teams in slot order, or clears the teams.
- **Sharing with allies**: players on a team get an **Allies** panel in the sidebar with buttons to send $250 or $1000 and to hand the selected units over. Online chat takes `/give <amount> <player>` and `/send <player>` (the selected units); a player is picked by the start of their name or their number. Credits and units only go to living allies. A handed-over unit loses its orders, and the receiver gets a line in the chat.
- **Chat**: online lobbies have a chat panel next to the slots, and the chat carries on in the match. Players on a team can also send to their allies only (the All/Allies button, or Tab in the input). Spectators see every line, allies-only ones included, but what they send once the match has started only reaches other spectators. The server keeps the last 50 lines, so a player who rejoins sees them again.

- **End-of-match stats**: when the game ends, a table shows every player's units built, lost and killed, buildings built, lost and destroyed, credits harvested, and the match length. Surrendering and cancelled builds don't count as losses.

There are no accounts. Each browser keeps a rejoin token for its seat, so closing the tab and opening the link again puts you back in the match. While a player is away the match keeps going: their base sits idle and can be attacked, and when they return their client replays the match log to catch up. The server's clock only stops when no human is connected at all. Rooms are deleted after 30 minutes with nobody connected, or 5 minutes after the match ends.

## Maps
The lobby's map picker sets the seed and the settings that shape the map:

- **Preset**: Random (a new map every match), or a named map with a fixed seed: Crossroads, Mirror Valley, Open Plains, Fair Fields, Highlands and Skirmish. A preset just sets the seed, symmetry, terrain and size, so you can change any of them afterwards.
- **Seed**: a number up to 999999. Leave it empty for a random map; **Roll** picks one so you can look at the preview before starting. The same seed, settings and player count always give the same map. `?seed=` on the URL still jumps into an offline 1v1.
- **Symmetry**: *Rotated 180°* (opposite bases are identical), *Mirrored* (the left half mirrored onto the right, so bases face each other across the middle), *None*, or *Auto* (rotated when the player count is even). Rotated and mirrored maps need an even number of players; with an odd count the map is not symmetric. Symmetric maps copy terrain, ore and gems exactly, so no start is better than another.

The picture in the lobby shows the map for the current number of players, with the start positions in player colours.

## Harvesters
- **Basic** (default): harvesters mine, return when full and unload, and never react to danger.
- **Smart**: harvesters also pull back to the refinery when an armed enemy their team can see gets within 7 tiles (or within range of an enemy defense), unload what they carry, mine only ore away from visible enemies and wait at the refinery if there is none, and go back to work by themselves once it is safe or ore has regrown. Enemies hiding in fog or forest can still ambush them.
- With either setting, a harvester with a visible enemy close by shows a pulsing red warning mark, so you can react.

## Terrain
With **Terrain: Rivers, roads and forests** (the default), maps get:

- **Cliffs** (grey rock): impassable. Each base sits behind an arc of cliffs facing the centre, with one gap towards the centre and one to the side, and more cliff ridges are scattered around the map.
- **Rivers**: impassable water running from the map edge between neighbouring bases towards the centre. They're crossed by **bridges** where roads meet them, and by a ford at the contested ore field.
- **Roads** link every base to the centre and, with 3 or more players, to its neighbours. Vehicles move 50% faster on roads and bridges, infantry 30%. Pathfinding prefers them when they're quicker.
- **Forests** slow vehicles to half speed (infantry to 80%) and block sight: units see the edge of a forest but not past it, so a unit two tiles into a forest is hidden until enemies come close. Units only pick targets their team can see, which makes forests good for ambushes. With No fog, nothing is hidden.

Buildings can go on grass and roads, but not in forest or on bridges. **Classic** keeps the older maps with rock and water blobs only.

## Units
- **Rifleman** (barracks): cheap infantry, strong against infantry, weak against vehicles.
- **Jeep** (factory): fast scout with long sight and a light machine gun. Good for exploring through the fog and hunting infantry, but fragile and nearly harmless against vehicles and buildings.
- **Tank** (factory): main battle unit, strong against vehicles and buildings.
- **Harvester** (factory, and one free with each refinery): gathers ore and brings it to a refinery.

### Ore
The lobby's **Ore** setting picks how fields behave over a match:
- **Regrows, gem fields** (default): both of the below.
- **Regrows**: ore tiles slowly grow back (up to 400 per tile), and empty tiles next to a rich tile are reseeded now and then, so fields creep a tile beyond where they started. A field mined completely bare stays bare, so it pays to leave some ore behind.
- **Gem fields**: the cores of the contested fields and the centre field are gems (blue diamonds). A gem is worth twice as much as ore, so a full load of gems brings in $1,000 instead of $500. Gem tiles hold half as much, so a field is worth the same in total but pays out faster. Gems never grow back.
- **Finite**: ore only runs out, as before.

## Defenses
- **Pillbox** (barracks): machine-gun bunker that shreds infantry, but does little to vehicles.
- **Gun Turret** (barracks): cannon that outranges tanks and is strong against vehicles.
- **Wall**: cheap concrete block that stops movement. Drag to lay a straight line of up to 8 segments: the build pays for the first one, and each extra one costs $25 on placement. Units never shoot walls on their own, only when ordered to, and walls don't keep you in the game.

Defenses and walls don't extend the area you can build in; only regular buildings do.

### Low power
When buildings use more power than you produce, pillboxes and turrets **go offline** and production slows. The lobby's **Low power** setting picks how harsh this is:
- **Full effects** (default): build speed and refinery unloading scale with produced / used power (down to 25%), the minimap goes dark except for your own units and buildings, and damaged power plants (and the construction yard) produce power in proportion to their health.
- **Slower builds only**: production runs at half speed; nothing else changes.
- **No effects**: a power shortage does nothing.

## Controls
- **LMB**: select / drag box (**Shift** adds; double-click selects all of that type on screen)
- **RMB**: context command: move, attack an enemy, harvest ore (harvesters), dock at a refinery. While placing a building, RMB cancels placement. With a barracks or factory selected, RMB sets its rally point, where new units walk to (RMB on the building itself clears it).
- **WASD** or **arrows**: scroll · click or drag the minimap to jump. There is no edge or middle-drag scrolling.
- **Spectating**: **0** whole map · **1–9** that player's view (also centers on their base). Clicking selects things for info only.
- **Shift+1–9** or **Ctrl+1–9**: save the selection as a control group (some browsers keep Ctrl+digit for switching tabs, so Shift always works) · **1–9**: select that group, press twice to center the view on it
- **Enter**: chat to everyone · **Shift+Enter**: chat to allies only (online). In the chat input Enter sends, Tab switches between everyone and allies, Esc closes it. Messages fade after 10 seconds.
- Sidebar: click to build; a finished structure shows READY, then click it again to place it. Right-click an item to cancel it (refunds what you've spent).

## Architecture

```
src/sim/     deterministic simulation: no DOM, no Pixi, no Math.random
src/net/     CommandTransport: LocalTransport (offline, 2-tick input delay), NetTransport (online), protocol
src/ai/      AI opponents; they issue Commands just like the player
src/render/  PixiJS renderer (reads sim state, interpolates between ticks)
src/input/   mouse/keyboard → selection (client-only) and Commands
src/ui/      start menu / lobby, HTML sidebar, minimap
server/      Node WebSocket game server (rooms, lobby, tick clock)
```

The simulation runs at a fixed 20 ticks/s and changes only through `applyCommand()` and `stepWorld()`. Positions are integers (1 tile = 256 units), randomness comes from a seeded PRNG stored in the world, and entities are always processed in id order. `stateHash()` fingerprints the state. By default maps scale with the player count (64×64 for 2 players up to 160×160 for 7–10), with starts spread around a ring. With an even player count the map is point-symmetric.

**Multiplayer** is deterministic lockstep, with the server owning the clock. Every tick, the server sends all clients the commands received since the previous tick, stamped with the sender's player id. It sends this even when there are none. Clients run a tick once its bundle has arrived, so a slow or absent player never stalls anyone else. A client that falls behind (hidden tab, rejoin) fast-forwards. The server runs its own copy of the sim: it drives the AI players, decides the winner, and compares the `stateHash()` that clients report every 100 ticks to detect desyncs. Commands from the network are shape-checked before they reach the log.
