| Design | Program | Echo at 0 ms (p50 / p95) | Echo at 80 ms (p50 / p95) | Echo at 200 ms (p50 / p95) | Bytes per key, up / down | Requests per key | 1,000 fast keys in order | Resize | Exit code | 200,000 lines | Ctrl-C stops a flood (p50) | After 2 s offline: lines missing / repeated | Output again after | Keys typed offline that arrived |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Tools only | bash on a real terminal | 1.9 / 4.7 | 109.6 / 155.3 | 303.3 / 397.4 | 1195 / 649 | 1.83 | yes | yes | yes | all in 2.5 s | 505 ms | 0 / 0 | 0.3–0.3 s | 10 of 10 |
| Tools only | simulated switch console | 1.5 / 2.9 | 109.7 / 154.7 | 306.5 / 396.5 | 1195 / 649 | 1.83 | yes | yes | yes | all in 2.5 s | 205 ms | 0 / 0 | 0.3–0.3 s | 10 of 10 |
| Tools and Events | bash on a real terminal | 1.4 / 3.3 | 83.7 / 89 | 203.1 / 205.7 | 705 / 662 | 1 | yes | yes | yes | all in 1.1 s | 194 ms | 0 / 0 | 0.4–3.3 s | 10 of 10 |
| Tools and Events | simulated switch console | 1.3 / 2 | 83.3 / 88.9 | 203.1 / 204.7 | 705 / 662 | 1 | yes | yes | yes | all in 1.1 s | 124 ms | 0 / 0 | 0.4–2.4 s | 10 of 10 |
| Realtime with the terminal profile | bash on a real terminal | 0.7 / 1.5 | 82.6 / 89.1 | 202.4 / 204.1 | 7 / 3 | 0 | yes | yes | yes | all in 0.8 s | 153 ms | 0 / 0 | 0.6–0.6 s | 0 of 10 |
| Realtime with the terminal profile | simulated switch console | 0.4 / 4.1 | 82.4 / 84.6 | 202.5 / 204.6 | 7 / 3 | 0 | yes | yes | yes | all in 0.7 s | 100 ms | 0 / 0 | 0.6–0.6 s | 0 of 10 |
| SSH, with the address from a tool | bash on a real terminal | 1 / 2.3 | 82.7 / 85.8 | 202.2 / 205.6 | 36 / 36 | 0 | yes | yes | yes | all in 1.2 s | 919 ms | 0 / 0 | 1.1–1.1 s | 0 of 10 |
| SSH, with the address from a tool | simulated switch console | 0.9 / 2 | 83 / 85.8 | 202.3 / 205.7 | 36 / 36 | 0 | yes | yes | yes | all in 0.7 s | 1307 ms | 0 / 0 | 1.1–1.1 s | 0 of 10 |
