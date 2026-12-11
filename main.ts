// Settled-launch rider for agent-fun/replay/v2 (pump.fun bonding curves).
//
// Strategy in three sentences: buy a coin a few slots after its CreateEvent,
// once the opening rush has settled, only when the wallet that signed the
// launch did not load up in the create slot. Exit on a quick take-profit, a
// stop-loss, a trailing stop once it pops, a short hold cap, or a long quiet
// stretch with no trades. One entry per coin, never a re-entry.
//
// The bot answers one hello, then one batch at a time, returning its orders
// per batch; every order is decided on a slot and fills two slots later.
// Deterministic: pure function of the batches the harness sends — no clock,
// no randomness, no I/O; iteration over insertion-ordered maps only.
//
// Why the filters: a launch wallet that buys big at create usually dumps on
// followers, so its create-slot buy is capped at 1.5 SOL; a single non-creator
// buyer holding over 80% of the early buy flow is the same pattern in another
// wallet. Creator identity is the wallet that signed the create (CreateEvent
// user), not the fee-recipient field: on 260 of 1222 creates in the dev
// dataset the two differ, and the launch wallet is the one that dumps.

import { runBot, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const BPS = 10_000n;
const FEE_BPS = 125n; // protocol 95 + creator 30 bps, from the hello fees
const LAMPORTS_PER_SOL = 1_000_000_000n;

// Entry window and filters (lamports where a size is meant).
const MIN_AGE = 2;
const MAX_AGE = 10;
const MIN_REAL_SOL = 1_000_000_000n;
const MAX_DEV_BUY = 1_500_000_000n;
const MAX_BUYER_SHARE_BPS = 8000n;
const STAKE = 500_000_000n;
const MIN_BUY = 5_000_000n;
const BUY_SLIP_BPS = 10000;
// Exits.
const STOP_LOSS_BPS = 1500n;
const TAKE_PROFIT_BPS = 1000n;
const TRAIL_ARM_BPS = 500n;
const TRAIL_BPS = 1000n;
const MAX_HOLD_SLOTS = 40;
const STALE_SLOTS = 600;
const COOLDOWN_SLOTS = 300;

interface Tape {
  mint: Pubkey;
  creator: Pubkey;
  createSlot: number;
  devBuy: bigint;
  buyers: Map<Pubkey, bigint>;
  /** Non-creator buy SOL only — the buyer-share filter divides by this. */
  buySol: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  buysSent: number;
  spentSent: bigint;
  exitedSlot: number;
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
}

/** What selling `tokens` against (vq, vt) pays after curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

const tapes = new Map<Pubkey, Tape>();
const held = new Map<Pubkey, Held>();
const selling = new Set<Pubkey>();

function hasPending(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
  for (const po of state.pending.values()) {
    if (po.order.mint === mint && po.order.side === side) return true;
  }
  return false;
}

await runBot({
  onBatch(state, batch: Batch): OrderInput[] {
    const traded = new Set<Pubkey>();
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        tapes.set(e.mint, {
          mint: e.mint,
          creator: e.user,
          createSlot: e.slot,
          devBuy: 0n,
          buyers: new Map(),
          buySol: 0n,
          devSold: false,
          lastTradeSlot: e.slot,
          buysSent: 0,
          spentSent: 0n,
          exitedSlot: -1,
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const t = tapes.get(e.mint);
        if (t === undefined) continue;
        traded.add(e.mint);
        const sol = BigInt(e.sol_amount);
        t.lastTradeSlot = e.slot;
        const isDev = e.user === t.creator;
        if (e.is_buy) {
          if (isDev && e.slot === t.createSlot) t.devBuy += sol;
          else if (!isDev) {
            t.buyers.set(e.user, (t.buyers.get(e.user) ?? 0n) + sol);
            t.buySol += sol;
          }
        } else if (isDev) {
          t.devSold = true;
        }
      } else {
        const t = tapes.get(e.mint);
        if (t !== undefined) {
          t.complete = true;
          t.done = true;
        }
      }
    }

    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const tx = state.txFeeLamports();
    const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
    for (const m of batch.marks) {
      marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
    }

    for (const f of batch.fills) {
      if (f.client_id.startsWith('_')) {
        held.delete(f.mint);
        selling.delete(f.mint);
        continue;
      }
      const h = held.get(f.mint);
      if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
      if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
        held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n });
      }
    }
    for (const mint of [...selling]) if (!hasPending(state, mint, 'sell')) selling.delete(mint);
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && !selling.has(mint) && !hasPending(state, mint, 'buy')) held.delete(mint);
    }

    // Exits first: every held position is re-priced against its cost each batch.
    for (const [mint, pos] of state.positions) {
      if (orders.length >= cap) break;
      if (selling.has(mint)) continue;
      const t = tapes.get(mint);
      let h = held.get(mint);
      if (h === undefined) {
        h = { openedSlot: state.slot, txPaid: tx, best: 0n };
        held.set(mint, h);
      }
      // Price the exit on the freshest reserves: the state's curves already
      // fold this batch's trades in, the marks lag them by one batch.
      let mk = marks.get(mint);
      const cv = state.curves.get(mint);
      if (cv !== undefined) mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
      if (mk === undefined) continue;
      const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
      const basis = pos.cost_lamports + h.txPaid;
      if (value > h.best) h.best = value;
      let exit = false;
      if (basis > 0n) {
        if (value * BPS >= basis * (BPS + TAKE_PROFIT_BPS)) exit = true;
        if (value * BPS <= basis * (BPS - STOP_LOSS_BPS)) exit = true;
        if (h.best * BPS >= basis * (BPS + TRAIL_ARM_BPS) && value * BPS <= h.best * (BPS - TRAIL_BPS)) exit = true;
      }
      if (state.slot - h.openedSlot >= MAX_HOLD_SLOTS) exit = true;
      if (t !== undefined && state.slot - t.lastTradeSlot >= STALE_SLOTS) exit = true;
      if (!exit) continue;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
      selling.add(mint);
      if (t !== undefined) {
        t.done = true;
        t.exitedSlot = state.slot;
      }
    }

    // Entries: only coins that traded in this batch, one per coin, only in the
    // age window, only when the launch looks clean.
    let free = state.freeCashLamports() - tx * BigInt(orders.length);
    let open = state.committedPositionCount();
    for (const mint of traded) {
      const t = tapes.get(mint);
      if (t === undefined) continue;
      if (orders.length >= cap) break;
      if (t.done || t.complete) continue;
      const age = state.slot - t.createSlot;
      if (age < MIN_AGE) continue;
      if (age > MAX_AGE) {
        t.done = true;
        continue;
      }
      if (t.buysSent > 0) continue;
      if (t.exitedSlot >= 0 && state.slot - t.exitedSlot < COOLDOWN_SLOTS) continue;
      if (open >= state.hello.caps.max_open_positions) continue;
      const curve = state.curves.get(t.mint);
      if (curve === undefined || curve.complete) continue;
      if (t.devSold) {
        t.done = true;
        continue;
      }
      if (curve.real_quote_reserves < MIN_REAL_SOL) continue;
      if (t.devBuy > MAX_DEV_BUY) continue;
      if (t.buySol > 0n) {
        let top = 0n;
        for (const v of t.buyers.values()) if (v > top) top = v;
        if (top * BPS > t.buySol * MAX_BUYER_SHARE_BPS) continue;
      }
      const room = STAKE - t.spentSent;
      if (room < MIN_BUY) continue;
      const maxBuy = state.maxBuyLamports(t.mint);
      const amount = room < maxBuy ? room : maxBuy;
      if (amount < MIN_BUY) continue;
      if (free < amount + tx) continue;
      orders.push({ side: 'buy', mint: t.mint, quote_lamports: amount, max_slippage_bps: BUY_SLIP_BPS });
      free -= amount + tx;
      t.buysSent += 1;
      t.spentSent += amount;
      open += 1;
    }
    return orders;
  },
});
