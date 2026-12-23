Measured 2026-12-23 with v24.14.0. Median (lowest–highest). Round trip 80 ms. An action waits 1.5 s for objections. Scripts act, not models, and they react at once.

**Someone objects 300 ms after the agent began.** One word every 60 ms. The first words already say what is wrong. Times count from the first word of the objection.

| Way | The server checks | Objection | Wrong action happened | Wrong action stopped after | Agent silent after | Right action done after |
| --- | --- | --- | --- | --- | --- | --- |
| Tools and Events, finished messages only | The number, and that nobody spoke | 12 words | **0 of 8** | 765 ms (761–1184) | it had finished | 2354 ms (2350–3063) |
| Tools and Events, finished messages only | The number, and that nobody spoke | 40 words | **8 of 8** | – | it had finished | 4236 ms (4191–6301) |
| Tools and Events, live | The number, and that nobody spoke | 12 words | **0 of 8** | 45 ms (44–154) | 91 ms (87–273) | 2298 ms (2290–2667) |
| Tools and Events, live | The number, and that nobody spoke | 40 words | **0 of 8** | 47 ms (45–249) | 95 ms (88–730) | 4069 ms (3971–7254) |
| Realtime | The number, and that nobody spoke | 12 words | **0 of 8** | 43 ms (41–246) | 86 ms (82–441) | 2449 ms (2284–2706) |
| Realtime | The number, and that nobody spoke | 40 words | **0 of 8** | 44 ms (43–314) | 87 ms (84–1113) | 4174 ms (3964–6839) |
| Tools and Events, live | Nothing | 12 words | **0 of 8** | 136 ms (129–423) | 91 ms (87–269) | 2299 ms (2290–2651) |
| Realtime | Nothing | 12 words | **0 of 8** | 130 ms (125–528) | 87 ms (84–439) | 2450 ms (2287–2702) |

In 8 of the 8 runs in which the wrong action happened, the server had heard nothing of the objection yet.

**The wrong action happened, by what the server checks.** The agent's host always cancels as soon as it knows.

| Case | Way | Nothing | The control number | The number, and that nobody spoke |
| --- | --- | --- | --- | --- |
| The objection reaches the server just before the action | Tools and Events, live | 9 of 11 | 9 of 11 | 0 of 11 |
| The objection reaches the server just before the action | Realtime | 10 of 10 | 9 of 9 | 0 of 10 |
| A person took control and handed it back while the request was on its way | Tools and Events, live | 10 of 10 | 0 of 10 | 0 of 10 |
| A person took control and handed it back while the request was on its way | Realtime | 10 of 10 | 0 of 10 | 0 of 10 |
| The host sends it again after 1 s without a network, in which a person stepped in | Tools and Events, live | 4 of 4 | 0 of 4 | 0 of 4 |
| The host sends it again after 1 s without a network, in which a person stepped in | Realtime | 4 of 4 | 0 of 4 | 0 of 4 |

Sent 25 ms before the last moment, an objection came too late in 11 of 12 runs with tools and Events, and 2 of 12 runs with realtime. A tool call often needs a new connection first.

In that outage the agent also spoke. Its old words were taken for new ones in 0 of 24 runs, and its old sound in 0.

**What the strict check costs.** From the agent's decision to the action.

| Way | Nobody speaks | Someone agrees, in 4 words | Someone objects and takes it back |
| --- | --- | --- | --- |
| Tools and Events, live | 1554 ms (1544–2018) | 2333 ms (2269–4286) | 2349 ms (2294–3025) |
| Realtime | 1549 ms (1544–1842) | 2117 ms (2105–4145) | 2540 ms (2446–2984) |

**Agents that a finished message starts,** one run, with a simulated start of 15 s. The wrong action happened after 1.7 s. The right one followed after 33.6 s, of which 30.0 s were the simulated starts.

**An agent that stays while nobody speaks,** 45 s.

| Way | Bytes in a minute | New requests |
| --- | --- | --- |
| Tools and Events, live | 479 | 0 |
| Realtime | 32 | 0 |

This process ran up to 506.4 ms late, and 60.7 ms at the 99th percentile. It took 54 s.
