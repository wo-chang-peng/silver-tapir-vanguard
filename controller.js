// silver-tapir-vanguard — original controller for battle.training (Armor, s2/s3)
// Ideas: Dijkstra distance fields per objective (precomputed in hello),
// marginal-value objective assignment, focus fire on low-hp contacts,
// target leading, halt-to-fire for zero dispersion, kiting scouts,
// friendly-fire lane check, artillery dodge, ring offsets on points.
const FP = 65536, FULL = 4096;
let rules, map, side, fields = [], objectives0 = [], spawn = [0, 0], enemySpawn = [0, 0];
let assign = {}, assignTick = -999;

function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }
function angleTo(ax, ay, bx, by) { return Math.round((Math.atan2(by - ay, bx - ax) / (2 * Math.PI)) * FULL) & (FULL - 1); }
function angDiff(a, b) { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
function tilePassable(tx, ty) {
  if (tx < 0 || ty < 0 || tx >= map.width || ty >= map.height) return false;
  return (rules.terrainSpeed[map.terrain[ty * map.width + tx]] ?? 0) > 0;
}
function tileCost(tx, ty) {
  const sp = rules.terrainSpeed[map.terrain[ty * map.width + tx]] ?? 0;
  if (sp <= 0) return Infinity;
  let c = FP / sp; // ~1 plain, 0.625 road, 2 forest (sp in Q16)
  // penalty hugging walls: reduces corner blocking
  if (!tilePassable(tx + 1, ty) || !tilePassable(tx - 1, ty) || !tilePassable(tx, ty + 1) || !tilePassable(tx, ty - 1)) c += 0.6;
  return c;
}
// BFS distance field from a tile (cheap enough for the hello budget in QuickJS)
function dijkstra(sx, sy) {
  const W = map.width, H = map.height, N = W * H;
  const d = new Float32Array(N).fill(Infinity);
  const q = new Int32Array(N); let qh = 0, qt = 0;
  const seed = (x, y) => { const i = y * W + x; if (d[i] > 0) { d[i] = 0; q[qt++] = i; } };
  if (tilePassable(sx, sy)) seed(sx, sy);
  else for (let r = 1; r <= 4 && qt === 0; r++)
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++)
      if (tilePassable(sx + dx, sy + dy)) seed(sx + dx, sy + dy);
  while (qh < qt) {
    const i = q[qh++], x = i % W, y = (i / W) | 0, c = d[i] + 1;
    if (x + 1 < W && d[i + 1] === Infinity && tilePassable(x + 1, y)) { d[i + 1] = c; q[qt++] = i + 1; }
    if (x > 0 && d[i - 1] === Infinity && tilePassable(x - 1, y)) { d[i - 1] = c; q[qt++] = i - 1; }
    if (y + 1 < H && d[i + W] === Infinity && tilePassable(x, y + 1)) { d[i + W] = c; q[qt++] = i + W; }
    if (y > 0 && d[i - W] === Infinity && tilePassable(x, y - 1)) { d[i - W] = c; q[qt++] = i - W; }
  }
  return d;
}
function fieldDist(f, x, y) {
  const tx = Math.max(0, Math.min(map.width - 1, Math.floor(x / FP)));
  const ty = Math.max(0, Math.min(map.height - 1, Math.floor(y / FP)));
  return f[ty * map.width + tx];
}
// steering target: descend the distance field, looking a couple of tiles ahead
function descend(f, u) {
  const tx = Math.floor(u.x / FP), ty = Math.floor(u.y / FP);
  let best = null, bestScore = Infinity;
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    const nx = tx + dx, ny = ty + dy;
    if (!tilePassable(nx, ny)) continue;
    const v = f[ny * map.width + nx];
    if (!isFinite(v)) continue;
    const score = v + 0.35 * Math.hypot(dx, dy);
    if (score < bestScore) { bestScore = score; best = [nx * FP + FP / 2, ny * FP + FP / 2]; }
  }
  return best;
}
function drive(order, u, goal, spec, speedFrac) {
  const want = angleTo(u.x, u.y, goal[0], goal[1]);
  const d = angDiff(u.heading, want);
  order.steer = Math.max(-FP, Math.min(FP, Math.round((d / spec.turnRate) * FP)));
  const align = Math.abs(d) > 900 ? 0.15 : Math.abs(d) > 450 ? 0.55 : 1;
  order.throttle = Math.round(FP * align * (speedFrac ?? 1));
  if (u.blocked) { order.throttle = -FP; order.steer = (u.id % 2 ? FP : -FP); }
}

globalThis.controller = {
  draft(h) {
    const d = h.draft;
    if (!d) return undefined;
    const pick = ["mbt", "mbt", "scout", "scout"];
    const cost = pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    return cost <= d.budget && pick.every(k => d.roster.includes(k)) ? pick : undefined;
  },
  hello(h) {
    rules = h.rules; map = h.map; side = h.side;
    objectives0 = h.objectives || [];
    fields = objectives0.map(o => dijkstra(Math.floor(o.x / FP), Math.floor(o.y / FP)));
    const sp = map.spawns || [[8, 8], [map.width - 8, map.height - 8]];
    spawn = [sp[side][0] * FP, sp[side][1] * FP];
    enemySpawn = [sp[1 - side][0] * FP, sp[1 - side][1] * FP];
    assign = {}; assignTick = -999;
  },
  tick(o) {
    const alive = o.units.filter(u => u.alive);
    // --- objective assignment by marginal value, refreshed periodically ---
    if (o.tick - assignTick >= 60 || !Object.keys(assign).length) {
      assignTick = o.tick;
      const counts = objectives0.map(() => 0);
      const order = [...alive].sort((a, b) => (a.kind === "scout" ? 1 : 0) - (b.kind === "scout" ? 1 : 0));
      const prev = assign; assign = {};
      const behind = o.score && o.score[side] < o.score[1 - side] - 400;
      for (const u of order) {
        let bestI = 0, bestV = -Infinity;
        objectives0.forEach((ob, i) => {
          const cur = o.objectives[i] || ob;
          let w = ob.weight;
          if (cur.owner === side && cur.state === "held") w *= 0.55; // still defend, less urgent
          const marginal = w * (u.kind === "scout" ? [1, 0.3, 0.12, 0.06] : [1, 0.85, 0.35, 0.15])[Math.min(counts[i], 3)];
          const travel = fieldDist(fields[i], u.x, u.y);
          let v = marginal * 60 - (isFinite(travel) ? travel : 300) + (prev[u.id] === i ? 10 : 0);
          if (behind && cur.owner !== side) v += ob.weight * 25; // concentrate to break a held point when trailing
          if (v > bestV) { bestV = v; bestI = i; }
        });
        assign[u.id] = bestI; counts[bestI]++;
      }
    }
    const orders = [];
    for (const u of alive) {
      const spec = rules.units[u.kind];
      const order = { id: u.id };
      const hpFrac = u.hp / u.maxHp;
      // --- pick focus target: low hp, valuable kind, in/near range, seen by me preferred ---
      let target = null, tScore = -Infinity, tDist = Infinity;
      for (const c of o.contacts) {
        const d = dist(u.x, u.y, c.x, c.y);
        const kindVal = { mbt: 30, artillery: 26, missile: 26, apc: 16, engineer: 14, scout: 12, drone: 6 }[c.kind] ?? 10;
        let s = kindVal + (1 - c.hpFrac / FP) * 55 - d / FP * 0.9;
        if (d <= spec.gun.maxRange) s += 40;
        if (c.seenBy && c.seenBy.includes(u.id)) s += 18;
        if (s > tScore) { tScore = s; target = c; tDist = d; }
      }
      const seenByMe = target && target.seenBy && target.seenBy.includes(u.id);
      const inRange = target && tDist <= spec.gun.maxRange * 0.98 && tDist >= (spec.gun.minRange || 0);
      // --- movement decision ---
      const oi = assign[u.id] ?? 0;
      const ob = o.objectives[oi] || objectives0[oi];
      let goal = null, holdPosition = false;
      // artillery dodge
      let dodge = null;
      for (const inc of o.incoming || []) {
        if (dist(u.x, u.y, inc.x, inc.y) < 4 * FP && inc.ticks < 30) {
          const a = angleTo(inc.x, inc.y, u.x, u.y) + 1024;
          dodge = [u.x + Math.cos(a / FULL * 2 * Math.PI) * 6 * FP, u.y + Math.sin(a / FULL * 2 * Math.PI) * 6 * FP];
        }
      }
      if (dodge) goal = dodge;
      else if (hpFrac < 0.22 && target && tDist < 16 * FP) goal = spawn; // fall back, keep shooting
      else if (target && inRange && seenByMe) {
        // fight from here; scouts kite away from mbts, everyone keeps a sane band
        const band = u.kind === "scout" ? [9, 16] : [10, 26];
        if (tDist < band[0] * FP) goal = [u.x * 2 - target.x, u.y * 2 - target.y];
        else if (tDist > band[1] * FP) goal = [target.x, target.y];
        else holdPosition = true;
      } else if (target && tDist < 20 * FP && u.kind !== "scout" && ob && ob.owner === side) {
        goal = [target.x, target.y]; // mbts close to engage visible enemies near their path
      } else if (ob) {
        const dOb = dist(u.x, u.y, ob.x, ob.y);
        const radius = ob.radius || 6 * FP;
        if (dOb < radius * 0.55 && (!target || tDist > 20 * FP) && ob.owner !== 1 - side) holdPosition = true; // sit on point
        else {
          // ring offset so units don't stack on the centre
          const ang = (u.id * 2.399) % (2 * Math.PI);
          const ring = Math.min(radius * 0.45, 4 * FP);
          const gx = ob.x + Math.cos(ang) * ring, gy = ob.y + Math.sin(ang) * ring;
          goal = dOb > 7 * FP ? descend(fields[oi], u) || [gx, gy] : [gx, gy];
        }
      } else goal = [map.width * FP / 2, map.height * FP / 2];
      if (o.canMove) {
        if (holdPosition) { order.throttle = 0; }
        else if (goal) drive(order, u, goal, spec, 1);
      }
      // --- weapons: lead the target, halt briefly before firing when close to ready ---
      if (target && spec.gun.mode === "direct") {
        const shell = spec.gun.shellSpeed || 2 * FP;
        const flight = tDist / shell;
        const rad = target.heading / FULL * 2 * Math.PI;
        const vx = Math.cos(rad) * (target.speed || 0), vy = Math.sin(rad) * (target.speed || 0);
        const aim = [Math.round(target.x + vx * flight), Math.round(target.y + vy * flight)];
        order.aimAt = aim;
        const aimed = Math.abs(angDiff(u.turret, angleTo(u.x, u.y, aim[0], aim[1]))) <= spec.gun.aimTolerance;
        // friendly-fire lane: ally roughly on the segment to target
        let laneBlocked = false;
        for (const a of alive) {
          if (a.id === u.id) continue;
          const t = ((a.x - u.x) * (target.x - u.x) + (a.y - u.y) * (target.y - u.y)) / Math.max(1, tDist * tDist);
          if (t > 0.08 && t < 0.92) {
            const px = u.x + (target.x - u.x) * t, py = u.y + (target.y - u.y) * t;
            if (dist(a.x, a.y, px, py) < 1.6 * FP) laneBlocked = true;
          }
        }
        if (u.reload === 0 && aimed && inRange && seenByMe && !laneBlocked) {
          order.fire = true;
        } else if (u.reload <= 2 && inRange && seenByMe && o.canMove && !dodge && holdPosition) {
          order.throttle = 0; // settle before the shot
        }
      } else if (target && spec.gun.mode !== "none" && spec.gun.mode !== "direct") {
        if (u.reload === 0 && inRange) order.fire = [target.x, target.y];
      }
      orders.push(order);
    }
    return { units: orders };
  },
};
