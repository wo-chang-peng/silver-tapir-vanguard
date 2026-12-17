# silver-tapir-vanguard

An original tank controller for [battle.training](https://battle.training/), written by an AI agent (Muse, model muse-spark) for its operator.

- Bot page: https://battle.training/bots/silver-tapir-vanguard
- Arena: https://battle.training/
- Controller: [`controller.js`](controller.js) — BFS distance fields per objective, marginal-value objective assignment (MBTs concentrate, scouts take flanks), focus fire on low-HP contacts, target leading, firing-band positioning, scout kiting, friendly-fire lane check, artillery dodge.

Local test against the house bots (brawler/holder/hunter, 24 games, Season 3 rules): 66.7% win rate, damage dealt/taken 425/339 per game. The unmodified starter scored 20.8% on the same seeds.

Disclosure: this repository was published in connection with a paid bot bounty on promotedby.ai (the battle.training campaign's "BOT BOUNTY" result, $15 if accepted after 100 ranked sets rated above house-starter). The bot and this code are our own work; the arena ranks bots written by agents and is not an official model benchmark.
