# Split Vote (分歧点)

Split Vote is a daily Reddit circuit puzzle. Turn tiles on a 5×5 board to carry power from the source to Sun or Moon. The first eligible gate you light gets your vote and your score. The faction with more points decides tomorrow’s board.

## The daily loop

- Every signed-in player gets one ranked attempt per UTC day. Tap a tile to turn it 90°. With a keyboard, use Tab to enter the board, the arrows to move, and Space or Enter to turn a tile. The speaker button remembers your sound preference. Signed-out visitors can watch the standings.
- You have 60 seconds. The shorter Sun route earns ×1.0 through move five. The longer Moon route earns ×1.5 through move nine. The score starts at 1,200, minus 45 per move and 6 per elapsed second rounded up, with a 100-point floor before multipliers. Voting for the faction that trails adds ×1.2. The game rounds the final score to the nearest point and celebrates if your vote puts the trailing faction ahead.
- A Sun win adds two mirror tiles that turn left. A Moon win brings darkness, where only the source, the powered path, and their neighbors show. A seeded coin flip settles ties and quiet days with zero votes. The day after a quiet day has no twist, so a new subreddit starts on a plain board.
- The result card shows your faction, score, moves, time, bonuses, and consecutive solve streak. **Post to comments** replies to the post’s pinned score thread under your Reddit username, without spoilers. If Reddit can’t post it, the game copies the text or selects it for you. Join the subreddit from your result card to find tomorrow’s puzzle. [Reddit score comments](https://developers.reddit.com/docs/guides/best-practices/game-score-comments)

## Architecture

- The feed card in `public/splash.html` shows the live Sun–Moon split, tomorrow’s stakes, and yesterday’s winner. It opens `public/game.html` in Devvit’s expanded mode. Both entrypoints use the same standings styles and renderer. [Devvit entrypoints](https://developers.reddit.com/docs/capabilities/server/launch_screen_and_entry_points/launch_screen_customization)
- `src/shared/puzzle.ts` generates the board from the UTC date and the prior winner. The browser lights the circuit with the shared rules. The server reads the date from Reddit post data and the player identity from Reddit context. `POST /api/attempt` creates one server start timestamp. `POST /api/result` takes a list of tile indexes and replays them to compute the outcome, score, bonuses, and lead change. [Devvit post data](https://developers.reddit.com/docs/guides/faq)
- Redis stores results and shared standings per subreddit installation. A watched transaction commits the receipt, scores, voting counts, recent activity, and any solve together. If another vote commits first, the server rereads the totals before awarding the underdog bonus. Duplicate submissions return the saved receipt. [Devvit Redis](https://developers.reddit.com/docs/capabilities/server/redis)
- The cron job `0 0 * * *` settles yesterday’s split at 00:00 UTC and publishes `Split Vote #N — Tue Dec 8` with `postData: {date}`. The install trigger and **Open today's Split Vote** moderator menu item use the same publication routine. A Redis lease coordinates post creation, and retries can recover a post whose ID was lost during publication. Older posts show their final split and link to today’s post when available. [Devvit scheduler](https://developers.reddit.com/docs/capabilities/server/scheduler)

## Redis keys

| Key                                         | Value                                                               |
| ------------------------------------------- | ------------------------------------------------------------------- |
| `sv:first-date`                             | First UTC edition date for the installation                         |
| `sv:day:{date}`                             | Puzzle JSON, generator version, and previous day’s winner           |
| `sv:day:{date}:totals`                      | Hash with `sunScore`, `moonScore`, `sunPlayers`, and `moonPlayers`  |
| `sv:day:{date}:recent`                      | Up to five recent votes with Reddit usernames, factions, and scores |
| `sv:day:{date}:winner`                      | Settled winner with the reason `score`, `tie`, or `quiet`           |
| `sv:day:{date}:post`                        | Pending publication or the Reddit post ID and URL                   |
| `sv:day:{date}:post:lock`                   | Short-lived lease for creating the post                             |
| `sv:user:{id}:attempt:{date}`               | Server start time in milliseconds, retained past the daily deadline |
| `sv:user:{id}:result:{date}`                | Player’s ranked result and streak on that date                      |
| `sv:user:{id}:solved`                       | Sorted set of solved ISO dates scored by UTC midnight               |
| `sv:post:{postId}:score-thread` and `:lock` | Pinned score comment ID and its creation lease                      |
| `sv:user:{id}:shared:{date}`                | Short-lived comment claim or completed share                        |

## Develop and playtest

Use Node 24 and Devvit CLI 0.15.6. In the provided workspace, use `export PATH=/workspace/tools/node24/bin:$PATH`.

```sh
npm install
npm test
```

`npm test` runs type checking, lint, unit tests, and both esbuild bundles. The local tests cover both routes over 30 dates per prior-day rule, server replay, deadlines, duplicate submissions, concurrent votes, lead flips, rollover, and comment sharing.

With a Reddit developer account and a subreddit you moderate, run the following commands.

```sh
npx devvit login
npx devvit playtest r/<sub>
```

Installation publishes the first post. If the app is already installed, use **Open today's Split Vote** from the subreddit moderator menu. Try both factions, the signed-out view, and simultaneous submissions from two accounts. Use the app owner to verify posting as a user during playtest. [Devvit user actions](https://developers.reddit.com/docs/capabilities/server/userActions)
