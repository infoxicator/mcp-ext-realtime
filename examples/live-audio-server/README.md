# Live audio (port 3111)

Two sources, one for each direction. It needs no key, no download and no paid API.

```sh
pnpm build:ext
pnpm --filter @mcp-realtime/live-audio-server start
```

**Motor sound** plays a simulated motor. All sound is generated. Above 2400 rpm it starts to knock. The server says the
speed but not that it knocks: the model has to hear it. `set_motor_speed` changes the speed for everyone, and says so if it could not.
Hosts without live audio can call `record_motor_clip` for two seconds of WAV.

**Microphone** analyses the user's voice and reports while they are still speaking. **By default it does not recognise words.** It detects a
voice from its pitch and level, and says that the user speaks, for how long and how loudly. Music or a steady hum can count as
a voice. Without live audio this server cannot hear the user.

To get words, name a local program that takes a WAV file and prints text. For example, with whisper.cpp and a model you downloaded:

```sh
LIVE_AUDIO_TRANSCRIBE='["whisper-cli","-m","ggml-tiny.en.bin","-nt","-np","-f"]' \
  pnpm --filter @mcp-realtime/live-audio-server start
```

The server runs it about every two seconds while the user speaks, and once more when they pause. The recording is deleted as soon as the program
ends. A caller has one microphone, and a new one replaces it. Without authentication everyone is the same caller, so the server
listens on loopback only. `LIVE_AUDIO_HOST` changes that.

**To compare the subscribed resource with observations:** ask the model to set the motor to 2800 rpm, then to 1000. The state changes with each, and you
hear the motor follow. On the microphone, speak for about five seconds and stop. The state changes when you start, every two seconds, and when you stop.

## Why not a tool, an Event or an App?

**Hearing the motor**

- For: the sound changes while the speed changes, and a model that takes live audio can react to it. A clip has to be asked for and misses what
  happens between clips.
- Against: the knock does not go away, so `record_motor_clip` answers "does it knock?" just as well. This demo shows that audio
  arrives, not that it is needed. Sound from server to host was not measured.

**Hearing the user**

- For: results took about 60 ms after a word, and 195 ms with the audio sent to a tool in 250 ms pieces. No existing feature tells a host
  that it should stream a microphone to a tool.
- Against: short pieces sent to a tool also give results while the user speaks, so what is missing is a convention rather than an ability.
  Conversation and poor networks were not tested.

**State**

- For observations: they arrive on the connection that carries the sound, with no extra request.
- Against: a subscribed resource gives the same text. Neither suits a long transcript, because each update repeats everything.

The numbers are from the [measurements](../../evidence/README.md), made with generated speech.
