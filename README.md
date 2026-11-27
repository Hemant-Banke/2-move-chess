# Two-Move Chess

Chess where every turn is **two moves**. Every other rule stays the same. Play a friend on one screen, take on Stockfish, or watch Stockfish play itself. You get move-by-move replay and a full game review.

![A game in progress with the best plan drawn as numbered arrows](docs/screenshots/game-best-moves.png)

## Quick start

No build step and no dependencies beyond Python 3, which macOS and most Linux systems already have:

```sh
python3 serve.py
# open http://localhost:8000
```

`serve.py` is a small static server that turns off browser caching, so a normal reload always picks up changes. Stockfish runs in a Web Worker, which browsers block on `file://` pages, so it needs to be served. Opening `index.html` directly still works for two-player games, but without the bot or review.

## Features

### Play

- **Classic or two-move:** the Setup tab's **Rules** switch turns the game into ordinary one-move chess. Everything else (bot, bot vs bot, replay, review) works in both.
- **Two players** on one screen, with optional auto-flip so each side sees the board from their own end.
- **vs Stockfish:** play White, Black or Random, at Easy, Medium or Hard strength.
- **Bot vs bot:** watch Stockfish play both sides, with a separate strength for White and Black. The Undo button becomes **Pause** / **Resume**, and Ctrl/⌘ + Z pauses and steps back one turn.
- Click or drag to move. Legal destinations are highlighted, and the two moves of the last turn are marked **1** and **2** on the board.
- Dots in each player bar show how many moves are left in the current turn.

![Playing Black against Stockfish on Hard, with the Setup tab open](docs/screenshots/vs-stockfish.png)

### Analyse

- **Game review:** rates every turn against the best plan found and tags it ★ best, ?! inaccuracy, ? mistake or ?? blunder. It shows a winning-chances graph (click it to jump to that point), accuracy for each side, and for any flagged turn what was played and the better plan, with **Show on board**, which draws that plan as arrows (green **1** = first move, blue **2** = second move).

![Game review flagging a blunder and showing the stronger plan](docs/screenshots/game-review.png)

### Replay

- Step through the game with the buttons under the move list, or click any move.
- **Replay** plays the whole game back automatically.
- **Play from here** discards the later moves and continues from the position you're viewing. It asks before discarding anything.

### Keyboard

| Key | Action |
| --- | --- |
| ← / → | Previous / next move |
| Home / End | Start of game / back to the live position |
| Space | Replay / pause |
| Ctrl/⌘ + Z | Undo (against the bot: back to the start of your turn; bot vs bot: pause and step back one turn) |
| Esc | Deselect, or cancel promotion |

## Rules

Each turn is two ordinary chess moves. The cases normal chess doesn't cover follow the convention of Marseillais chess, an established two-move variant:

- The same piece may move twice in one turn.
- Every move must leave your own king safe, so if you're in check your **first** move must escape it.
- If your **first** move gives check, your turn ends there. Otherwise the second move could capture the king.
- If there is no legal second move, the turn passes.
- **Checkmate / stalemate:** the side to move has no legal move, in check / not in check.
- **En passant** works against a pawn that double-stepped on either of the opponent's last two moves.
- **Draws:** stalemate, threefold repetition, insufficient material, and 50 turns each without a capture or pawn move.

## How Stockfish is used

Stockfish only knows normal one-move-per-turn chess, so `bot.js` adapts it:

- **Bot:** takes Stockfish's top first moves, then its top second moves from each result (same side to move again). It scores each pair by trying the opponent's strongest first moves plus every capture, then searching again with the opponent to move once more. That catches "attack, then capture" in a single turn. The pair with the best worst case is played. Strength levels change how many candidates are tried, the search depth, and how much randomness is added.
- **Game review:** evaluates each turn from the side to move, converted to a winning percentage with the Lichess win% curve, and compares the plan actually played with the best plan using that same evaluation, so the two scores are directly comparable.

Stockfish wasn't trained on this variant, so treat its numbers as a strong guide rather than the truth. Big blunders are reliably caught; small inaccuracy tags are rougher.

## Project layout

| Path | What it is |
| --- | --- |
| `index.html`, `styles.css`, `app.js` | The UI: board, sidebar tabs, replay, review |
| `engine.js` | Rules engine: move generation, two-move turns, check, mate, draws. Verified against standard perft test positions. |
| `bot.js` | Stockfish UCI wrapper, the two-move bot and turn review |
| `serve.py` | No-cache local dev server |
| `vendor/stockfish/` | Stockfish 19 lite single-threaded WASM build (from the `stockfish` npm package) |
| `docs/screenshots/` | Images used in this README |

## License note

Stockfish is GPLv3; its license is in `vendor/stockfish/Copying.txt`. If you distribute this app with Stockfish bundled, the GPL applies to that distribution.
