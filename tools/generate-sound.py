"""Generate the original, locally hosted move cue; no third-party audio."""
import math,struct,wave,pathlib
samples=[]
for i in range(3528):
 t=i/44100; envelope=math.exp(-65*t)
 samples.append(struct.pack('<h',int(12000*envelope*(.7*math.sin(2*math.pi*620*t)+.3*math.sin(2*math.pi*910*t)))))
with wave.open(str(pathlib.Path(__file__).resolve().parents[1]/'frontend/assets/move.wav'),'wb') as w:
 w.setnchannels(1);w.setsampwidth(2);w.setframerate(44100);w.writeframes(b''.join(samples))
