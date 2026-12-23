96 incidents. Event loop lateness, 99th percentile: 19 / 59 ms (median / worst run). 13 runs were repeated because they failed or the computer was too busy.

### Good conditions (clean, 36 incidents)

|  | Order | Sound | Report |
| --- | --- | --- | --- |
| realtime, host history | 36/36 | 36/36 | 36/36 |
| polled tools, host history | 36/36 | 36/36 | 36/36 |
| subscribed state, host history | 33/36, 3 undecided | 36/36 | 33/36, 3 cautious |
| server history tools | 36/36 | 36/36 | 36/36 |
| Events and server history tools | 36/36 | 36/36 | 36/36 |
| Events believed, server history tools | 32/36, **4 wrong** | 36/36 | 32/36, 4 cautious |
| realtime, host and server history | 36/36 | 36/36 | 36/36 |
| realtime, 1 picture a second | 33/36, 3 undecided | 36/36 | 33/36, 3 cautious |
| realtime, host keeps 4 s | 4/36, 32 undecided | 0/36, 36 undecided | 8/36, 16 cautious, 12 **false alarm** |
| realtime, newest only | 4/36, 32 undecided | 0/36, 36 undecided | 8/36, 16 cautious, 12 **false alarm** |
| realtime, arrival times | 31/36, 5 undecided | 24/36, 12 undecided | 24/36, 12 **false alarm** |
| realtime, servers' times believed | 36/36 | 36/36 | 36/36 |

### Servers' clocks are 0.3 to 2.5 s off, and say that they do not know (clocks-wrong, 12 incidents)

|  | Order | Sound | Report |
| --- | --- | --- | --- |
| realtime, host history | 12/12 | 12/12 | 12/12 |
| polled tools, host history | 12/12 | 12/12 | 12/12 |
| subscribed state, host history | 11/12, 1 undecided | 11/12, 1 undecided | 11/12, 1 **false alarm** |
| server history tools | 12/12 | 12/12 | 12/12 |
| Events and server history tools | 12/12 | 12/12 | 12/12 |
| Events believed, server history tools | 12/12 | 12/12 | 12/12 |
| realtime, host and server history | 12/12 | 12/12 | 12/12 |
| realtime, 1 picture a second | 11/12, 1 undecided | 11/12, 1 undecided | 10/12, 1 cautious, 1 **false alarm** |
| realtime, host keeps 4 s | 0/12, 12 undecided | 0/12, 12 undecided | 0/12, 6 cautious, 6 **false alarm** |
| realtime, newest only | 0/12, 12 undecided | 0/12, 12 undecided | 0/12, 6 cautious, 6 **false alarm** |
| realtime, arrival times | 10/12, 2 undecided | 8/12, 4 undecided | 8/12, 4 **false alarm** |
| realtime, servers' times believed | 8/12, 2 undecided, **2 wrong** | 11/12, 1 undecided | 7/12, 2 cautious, 3 **false alarm** |

### Measurements arrive up to 2.5 s late and out of order (late-telemetry, 12 incidents)

|  | Order | Sound | Report |
| --- | --- | --- | --- |
| realtime, host history | 10/12, 2 undecided | 12/12 | 10/12, 2 **false alarm** |
| polled tools, host history | 10/12, 2 undecided | 12/12 | 10/12, 2 **false alarm** |
| subscribed state, host history | 7/12, 5 undecided | 11/12, 1 undecided | 6/12, 4 cautious, 2 **false alarm** |
| server history tools | 11/12, 1 undecided | 12/12 | 11/12, 1 **false alarm** |
| Events and server history tools | 11/12, 1 undecided | 12/12 | 11/12, 1 **false alarm** |
| Events believed, server history tools | 12/12 | 12/12 | 12/12 |
| realtime, host and server history | 11/12, 1 undecided | 12/12 | 11/12, 1 **false alarm** |
| realtime, 1 picture a second | 7/12, 5 undecided | 11/12, 1 undecided | 7/12, 3 cautious, 2 **false alarm** |
| realtime, host keeps 4 s | 0/12, 12 undecided | 0/12, 12 undecided | 0/12, 6 cautious, 6 **false alarm** |
| realtime, newest only | 0/12, 12 undecided | 0/12, 12 undecided | 0/12, 6 cautious, 6 **false alarm** |
| realtime, arrival times | 9/12, 3 undecided | 7/12, 5 undecided | 7/12, 5 **false alarm** |
| realtime, servers' times believed | 10/12, 2 undecided | 11/12, 1 undecided | 10/12, 2 **false alarm** |

### The host has no network for 3 s around the incident (network-lost, 12 incidents)

|  | Order | Sound | Report |
| --- | --- | --- | --- |
| realtime, host history | 0/12, 12 undecided | 6/12, 6 undecided | 0/12, 6 cautious, 6 **false alarm** |
| polled tools, host history | 12/12 | 12/12 | 12/12 |
| subscribed state, host history | 0/12, 12 undecided | 6/12, 6 undecided | 0/12, 6 cautious, 6 **false alarm** |
| server history tools | 12/12 | 12/12 | 12/12 |
| Events and server history tools | 12/12 | 12/12 | 12/12 |
| Events believed, server history tools | 12/12 | 12/12 | 12/12 |
| realtime, host and server history | 12/12 | 12/12 | 12/12 |
| realtime, 1 picture a second | 0/12, 12 undecided | 6/12, 6 undecided | 0/12, 6 cautious, 6 **false alarm** |
| realtime, host keeps 4 s | 0/12, 12 undecided | 0/12, 12 undecided | 0/12, 6 cautious, 6 **false alarm** |
| realtime, newest only | 0/12, 12 undecided | 0/12, 12 undecided | 0/12, 6 cautious, 6 **false alarm** |
| realtime, arrival times | 0/12, 12 undecided | 6/12, 6 undecided | 0/12, 6 cautious, 6 **false alarm** |
| realtime, servers' times believed | 0/12, 12 undecided | 6/12, 6 undecided | 0/12, 6 cautious, 6 **false alarm** |

### The user refuses the camera (camera-refused, 12 incidents)

|  | Order | Sound | Report |
| --- | --- | --- | --- |
| realtime, host history | 12/12 | 12/12 | 12/12 |
| polled tools, host history | 12/12 | 12/12 | 12/12 |
| subscribed state, host history | 12/12 | 12/12 | 12/12 |
| server history tools | 12/12 | 12/12 | 12/12 |
| Events and server history tools | 12/12 | 12/12 | 12/12 |
| Events believed, server history tools | 12/12 | 12/12 | 12/12 |
| realtime, host and server history | 12/12 | 12/12 | 12/12 |
| realtime, 1 picture a second | 12/12 | 12/12 | 12/12 |
| realtime, host keeps 4 s | 12/12 | 0/12, 12 undecided | 9/12, 3 **false alarm** |
| realtime, newest only | 12/12 | 0/12, 12 undecided | 9/12, 3 **false alarm** |
| realtime, arrival times | 12/12 | 7/12, 5 undecided | 10/12, 2 **false alarm** |
| realtime, servers' times believed | 12/12 | 12/12 | 12/12 |

### Servers keep only 3 s (short-server-memory, 12 incidents)

|  | Order | Sound | Report |
| --- | --- | --- | --- |
| realtime, host history | 12/12 | 12/12 | 12/12 |
| polled tools, host history | 12/12 | 12/12 | 12/12 |
| subscribed state, host history | 12/12 | 12/12 | 12/12 |
| server history tools | 0/12, 12 undecided | 0/12, 12 undecided | 0/12, 6 cautious, 6 **false alarm** |
| Events and server history tools | 6/12, 6 undecided | 0/12, 12 undecided | 0/12, 6 cautious, 6 **false alarm** |
| Events believed, server history tools | 12/12 | 0/12, 12 undecided | 0/12, 6 cautious, 6 **false alarm** |
| realtime, host and server history | 12/12 | 12/12 | 12/12 |
| realtime, 1 picture a second | 12/12 | 12/12 | 12/12 |
| realtime, host keeps 4 s | 0/12, 12 undecided | 0/12, 12 undecided | 0/12, 6 cautious, 6 **false alarm** |
| realtime, newest only | 0/12, 12 undecided | 0/12, 12 undecided | 0/12, 6 cautious, 6 **false alarm** |
| realtime, arrival times | 12/12 | 7/12, 5 undecided | 7/12, 5 **false alarm** |
| realtime, servers' times believed | 12/12 | 12/12 | 12/12 |

### Good conditions, by kind of incident: order right

|  | vibration-first | light-first | close-together | same-moment | light-only | vibration-only | nothing | planned-work | other-light |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| realtime, host history | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 |
| polled tools, host history | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 |
| subscribed state, host history | 4/4 | 4/4 | 1/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 |
| server history tools | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 |
| Events and server history tools | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 |
| Events believed, server history tools | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 0/4, **4 wrong** |
| realtime, host and server history | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 |
| realtime, 1 picture a second | 4/4 | 4/4 | 1/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 |
| realtime, host keeps 4 s | 0/4 | 0/4 | 0/4 | 4/4 | 0/4 | 0/4 | 0/4 | 0/4 | 0/4 |
| realtime, newest only | 0/4 | 0/4 | 0/4 | 4/4 | 0/4 | 0/4 | 0/4 | 0/4 | 0/4 |
| realtime, arrival times | 4/4 | 4/4 | 4/4 | 4/4 | 0/4 | 3/4 | 4/4 | 4/4 | 4/4 |
| realtime, servers' times believed | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 | 4/4 |

### What one question costs, in good conditions (means)

|  | Following, KB | Asking, KB | HTTP requests | Model turns | Images | Text, characters | Tokens, estimate |
| --- | --- | --- | --- | --- | --- | --- | --- |
| realtime, host history | 747 | 0 | 10 | 7 | 16 | 12410 | 4371 |
| polled tools, host history | 918 | 0 | 33 | 7 | 16 | 12419 | 4373 |
| subscribed state, host history | 225 | 0 | 90 | 8 | 11 | 17297 | 5152 |
| server history tools | 10 | 507 | 6 | 8 | 17 | 11608 | 4192 |
| Events and server history tools | 17 | 791 | 10 | 6 | 5 | 8960 | 2623 |
| Events believed, server history tools | 17 | 696 | 10 | 5 | 1 | 8207 | 2103 |
| realtime, host and server history | 747 | 2 | 10 | 7 | 16 | 14497 | 4888 |

### Keeping watch: when the model starts

|  | Report | Report, good conditions | Woken after the first sign, ms (median / worst) | Reported after the last sign, ms (median / worst) | Wakes | Turns | Tokens, estimate | Stale actions refused |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| realtime, a turn every 3 s | 90/96, 6 cautious | 36/36 | 1466 / 2483 | 2884 / 4204 | 2.3 | 16 | 7336 | 4 |
| server history, a turn every 3 s | 88/96, 5 cautious, 1 **missed**, 2 **false alarm** | 36/36 | 1494 / 2492 | 2752 / 4027 | 2.3 | 14 | 7486 | 4 |
| realtime, host notices | 90/96, 6 cautious | 36/36 | 80 / 1591 | 2892 / 4277 | 0.8 | 10 | 3943 | 4 |
| polled tools, host notices | 96/96 | 36/36 | 1078 / 3343 | 2732 / 3861 | 0.8 | 9 | 4004 | 4 |
| Events wake the model | 87/96, 6 cautious, 3 **false alarm** | 36/36 | 75 / 159 | 1826 / 3358 | 0.8 | 7 | 2235 | 4 |
