Measured 2026-12-22 with v24.14.0. Median (lowest–highest). Scripts speak, not models.

**Text.** A turn has 60 words, one every 60 ms. Another agent objects at word 21.

| Round trip | Way | From the end of a turn to the first word of the answer | From the wrong word to the stop | Words said after the wrong one | Words others got after it |
| --- | --- | --- | --- | --- | --- |
| 0 ms | Tools and Events, finished messages only | 8 ms (6–16) | not possible: the turn ends after 2340 ms (2338–2341) | 39 (39–39) | 39 (39–39) |
| 0 ms | Tools and Events, live | 8 ms (6–13) | 4 ms (3–9) | 0 (0–0) | 0 (0–0) |
| 0 ms | Realtime | 8 ms (6–14) | 3 ms (1–9) | 0 (0–0) | 0 (0–0) |
| 80 ms | Tools and Events, finished messages only | 176 ms (171–182) | not possible: the turn ends after 2340 ms (2339–2341) | 39 (39–39) | 39 (39–39) |
| 80 ms | Tools and Events, live | 175 ms (171–330) | 173 ms (168–332) | 2 (2–5) | 1 (1–4) |
| 80 ms | Realtime | 166 ms (163–178) | 165 ms (163–167) | 2 (2–2) | 1 (1–1) |
| 200 ms | Tools and Events, finished messages only | 411 ms (407–813) | not possible: the turn ends after 2340 ms (2339–2340) | 39 (39–39) | 39 (39–39) |
| 200 ms | Tools and Events, live | 414 ms (407–812) | 413 ms (411–816) | 6 (6–13) | 3 (3–10) |
| 200 ms | Realtime | 405 ms (403–409) | 405 ms (404–406) | 6 (6–6) | 3 (3–3) |

**Sound.** 24 kHz PCM. Another agent objects at the 21st frame of 20 ms.

| Round trip | Way | From the last sound to the first sound of the answer | From the wrong sound to the stop | Sound played after the wrong one |
| --- | --- | --- | --- | --- |
| 0 ms | Tools and Events, live | 89 ms (66–92) | 66 ms (62–124) | 60 ms (60–120) |
| 0 ms | The same, with each 20 ms of sound sent alone | 8 ms (4–13) | 3 ms (2–7) | 0 ms (0–0) |
| 0 ms | Realtime | 6 ms (2–12) | 1 ms (0–12) | 0 ms (0–0) |
| 80 ms | Tools and Events, live | 240 ms (235–409) | 233 ms (225–394) | 220 ms (220–380) |
| 80 ms | The same, with each 20 ms of sound sent alone | 176 ms (171–397) | 172 ms (170–331) | 160 ms (160–320) |
| 80 ms | Realtime | 167 ms (164–173) | 167 ms (165–182) | 160 ms (160–160) |
| 200 ms | Tools and Events, live | 517 ms (514–931) | 480 ms (423–880) | 460 ms (420–880) |
| 200 ms | The same, with each 20 ms of sound sent alone | 415 ms (411–740) | 426 ms (423–822) | 420 ms (400–820) |
| 200 ms | Realtime | 406 ms (404–411) | 404 ms (403–409) | 400 ms (400–400) |

**A listener without network for 2 s, at a round trip of 80 ms.** 50 words and 5 s of sound.

| Way | Words lost | Sound lost | Words complete after the network returned |
| --- | --- | --- | --- |
| Tools and Events, live | 0 (0–0) | 2280 ms (2220–4140) | 1176 ms (340–4894) |
| Realtime | 0 (0–0) | 2600 ms (2600–2600) | 587 ms (587–588) |

**Traffic of one turn, at a round trip of 80 ms.** Bytes with all headers, without TLS.

| Way | 60 words: the speaker sends | One listener gets | Requests | 2 s of sound: the speaker sends | One listener gets | Requests |
| --- | --- | --- | --- | --- | --- | --- |
| Tools and Events, finished messages only | 1.7 KB | 3.0 KB | 2 | – | – | – |
| Tools and Events, live | 47.7 KB | 26.0 KB | 61 | 161.4 KB | 135.8 KB | 48 |
| The same, with each 20 ms of sound sent alone | – | – | – | 200.6 KB | 158.7 KB | 102 |
| Realtime | 5.4 KB | 7.5 KB | 0 | 95.5 KB | 95.8 KB | 0 |

**Three agents that all want to answer, 12 s, at a round trip of 80 ms.**

| Way | Rule | Turns | Time in which several spoke | Words that nobody heard |
| --- | --- | --- | --- | --- |
| Tools and Events, live | One at a time | 10 | 0% | 12 |
| Tools and Events, live | None | 32 | 54% | 0 |
| Realtime | One at a time | 10 | 0% | 6 |
| Realtime | None | 32 | 53% | 0 |

**Two agents that always answer, 6 s.**

| Limit | Turns | Stopped by itself |
| --- | --- | --- |
| None | 45 | No |
| 12 | 12 | Yes |

The test process itself was late by 0.6 ms at the median and 2.2 ms at the 99th percentile.
