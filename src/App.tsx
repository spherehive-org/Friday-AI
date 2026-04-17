import { useEffect, useRef, useState, useCallback } from 'react';
import { GoogleGenAI, Modality } from "@google/genai";
import { Mic, MicOff, Settings, Volume2, VolumeX, Menu, Command, Sparkles, MessageSquare } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

// --- Types ---
interface AudioProcessor {
  context: AudioContext;
  analyser: AnalyserNode;
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  worklet: AudioWorkletNode;
}

// --- Constants ---
const SAMPLE_RATE = 16000;
const VOICE_OPTIONS = [
  { name: 'Zephyr', description: 'Deep & Professional' },
  { name: 'Kore', description: 'Warm & Friendly' },
  { name: 'Fenrir', description: 'Bold & Strong' },
  { name: 'Puck', description: 'Cheerful & Bright' },
  { name: 'Charon', description: 'Quiet & Calm' },
];

export default function App() {
  const [isInitialized, setIsInitialized] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [status, setStatus] = useState<'idle' | 'listening' | 'processing' | 'speaking'>('idle');
  const [selectedVoice, setSelectedVoice] = useState('Zephyr');
  const [wakeWordDetected, setWakeWordDetected] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [transcript, setTranscript] = useState('');
  const [aiResponse, setAiResponse] = useState('');
  const [showSettings, setShowSettings] = useState(false);

  const aiRef = useRef<any>(null);
  const sessionRef = useRef<any>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const recognitionRef = useRef<any>(null);
  const audioQueueRef = useRef<Float32Array[]>([]);
  const isPlayingRef = useRef(false);

  // --- Audio Utilities ---

  // Convert Float32 to Int16 PCM Base64 safely
  const float32ToPcmBase64 = (buffer: Float32Array): string => {
    const pcm = new Int16Array(buffer.length);
    for (let i = 0; i < buffer.length; i++) {
        const s = Math.max(-1, Math.min(1, buffer[i]));
        pcm[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
    }
    
    // Safety check for large arrays to avoid stack overflow with spread
    const bytes = new Uint8Array(pcm.buffer);
    let binary = '';
    const len = bytes.byteLength;
    for (let i = 0; i < len; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  };

  // Play PCM Base64
  const playPcmBase64 = async (base64Data: string) => {
    if (!audioContextRef.current) return;
    
    try {
      const binaryString = atob(base64Data);
      const bytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }
      const pcmData = new Int16Array(bytes.buffer);
      const floatData = new Float32Array(pcmData.length);
      for (let i = 0; i < pcmData.length; i++) {
        floatData[i] = pcmData[i] / 32768.0;
      }
      
      audioQueueRef.current.push(floatData);
      if (!isPlayingRef.current) {
        processAudioQueue();
      }
    } catch (err) {
      console.error("Audio playback error:", err);
    }
  };

  const processAudioQueue = async () => {
    if (audioQueueRef.current.length === 0 || !audioContextRef.current) {
      isPlayingRef.current = false;
      setStatus(prev => prev === 'speaking' ? 'idle' : prev);
      return;
    }

    isPlayingRef.current = true;
    setStatus('speaking');
    const floatData = audioQueueRef.current.shift()!;
    const buffer = audioContextRef.current.createBuffer(1, floatData.length, SAMPLE_RATE);
    buffer.getChannelData(0).set(floatData);
    
    const source = audioContextRef.current.createBufferSource();
    source.buffer = buffer;
    source.connect(audioContextRef.current.destination);
    
    // Visualize speaking level
    const analyser = audioContextRef.current.createAnalyser();
    source.connect(analyser);
    
    source.onended = () => {
      processAudioQueue();
    };
    source.start();
  };

  // --- AI Initialization ---

  const initFriday = useCallback(async () => {
    if (isInitialized) return;

    // Check for selected API key as per environment guidelines
    if ((window as any).aistudio && !(await (window as any).aistudio.hasSelectedApiKey())) {
      await (window as any).aistudio.openSelectKey();
    }

    try {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      aiRef.current = ai;

      // Initialize Web Speech Recognition for Wake Word
      const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (SpeechRecognition) {
        const recognition = new SpeechRecognition();
        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.lang = 'en-US';

        recognition.onresult = (event: any) => {
          const last = event.results.length - 1;
          const text = event.results[last][0].transcript.toLowerCase();
          
          if (text.includes('friday')) {
            if (!wakeWordDetected) {
              setWakeWordDetected(true);
              startSession();
            }
          }
        };

        recognition.onerror = (err: any) => console.error("Speech Recognition Error:", err);
        recognition.onend = () => {
           if (isListening) recognition.start();
        };
        
        recognitionRef.current = recognition;
      }

      setIsInitialized(true);
    } catch (err) {
      console.error("Initialization failed:", err);
    }
  }, [isInitialized, isListening, wakeWordDetected]);


  // --- Session Management ---

  const startSession = async () => {
    if (!aiRef.current) return;

    try {
      setStatus('listening');
      
      const session = await aiRef.current.live.connect({
        model: "gemini-3.1-flash-live-preview",
        callbacks: {
          onopen: () => {
            console.log("Friday is online.");
            startMicStreaming();
          },
          onmessage: (message: any) => {
            const base64Audio = message.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
            if (base64Audio) {
              playPcmBase64(base64Audio);
            }

            if (message.serverContent?.modelTurn?.parts?.[0]?.text) {
              setAiResponse(message.serverContent.modelTurn.parts[0].text);
            }

            // Handle Transcriptions
            if (message.serverContent?.modelTurn?.parts?.[0]?.text) {
              setAiResponse(message.serverContent.modelTurn.parts[0].text);
            }

            if (message.serverContent?.interrupted) {
              audioQueueRef.current = [];
              // stop current playback if possible
            }
          },
          onerror: (err: any) => console.error("Session error:", err),
          onclose: () => {
            console.log("Friday is offline.");
            stopMicStreaming();
          }
        },
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: selectedVoice } },
          },
          outputAudioTranscription: {},
          inputAudioTranscription: {},
          systemInstruction: "You are FRIDAY, a highly advanced, intelligent, and human-friendly AI assistant. Your tone is sophisticated yet warm, efficient but empathetic. You speak directly to the user as if you were a human colleague. Never sound robotic. Act like JARVIS/FRIDAY from Iron Man but more accessible. Keep your responses concise yet meaningful. If the user just calls your name, acknowledge them with a classic 'At your service' or 'How can I help you today?'. You can understand natural language commands and context expertly.",
        },
      });

      sessionRef.current = session;
    } catch (err) {
      console.error("Failed to start session:", err);
      setStatus('idle');
    }
  };

  const startMicStreaming = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ 
        audio: {
          channelCount: 1,
          sampleRate: SAMPLE_RATE,
          echoCancellation: true,
          noiseSuppression: true
        } 
      });
      micStreamRef.current = stream;

      const audioContext = new AudioContext({ sampleRate: SAMPLE_RATE });
      audioContextRef.current = audioContext;
      
      const source = audioContext.createMediaStreamSource(stream);
      const processor = audioContext.createScriptProcessor(4096, 1, 1);
      
      source.connect(processor);
      processor.connect(audioContext.destination);

      processor.onaudioprocess = (e) => {
        const inputData = e.inputBuffer.getChannelData(0);
        
        // Calculate audio level for UI
        let sum = 0;
        for (let i = 0; i < inputData.length; i++) {
          sum += inputData[i] * inputData[i];
        }
        setAudioLevel(Math.sqrt(sum / inputData.length));

        // Send to Gemini
        if (sessionRef.current) {
          const base64 = float32ToPcmBase64(inputData);
          sessionRef.current.sendRealtimeInput({
            audio: { data: base64, mimeType: 'audio/pcm;rate=16000' }
          });
        }
      };

    } catch (err) {
      console.error("Mic access failed:", err);
    }
  };

  const stopMicStreaming = () => {
    micStreamRef.current?.getTracks().forEach(t => t.stop());
    audioContextRef.current?.close();
    sessionRef.current = null;
    setStatus('idle');
    setWakeWordDetected(false);
  };

  const toggleFriday = () => {
    if (isListening) {
      recognitionRef.current?.stop();
      stopMicStreaming();
    } else {
      initFriday();
      recognitionRef.current?.start();
    }
    setIsListening(!isListening);
  };

  useEffect(() => {
    return () => {
      stopMicStreaming();
      recognitionRef.current?.stop();
    };
  }, []);

  useEffect(() => {
    if (sessionRef.current && isListening) {
      stopMicStreaming();
      setTimeout(startSession, 500); 
    }
  }, [selectedVoice]);

  // --- Animation Variants ---
  const ringVariants = {
    idle: { scale: 1, opacity: 0.3, transition: { duration: 2, repeat: Infinity } },
    listening: { scale: [1, 1.05, 1], opacity: [0.3, 0.4, 0.3], transition: { duration: 2, repeat: Infinity } },
    active: { scale: [1, 1.2, 1], opacity: [0.4, 0.7, 0.4], transition: { duration: 1, repeat: Infinity } },
    speaking: { scale: [1, 1.15, 1], opacity: [0.5, 0.9, 0.5], transition: { duration: 0.4, repeat: Infinity } },
  };

  const getStatusVariant = () => {
    if (status === 'speaking') return 'speaking';
    if (wakeWordDetected) return 'active';
    if (isListening) return 'listening';
    return 'idle';
  };

  return (
    <div className="min-h-screen bg-bg text-ink font-sans selection:bg-ink selection:text-white overflow-hidden flex flex-col relative">
      {/* Absolute Header Navigation */}
      <nav className="absolute top-10 left-[60px] right-[60px] flex justify-between items-center z-20">
        <div className="text-2xl font-bold tracking-tight lowercase">friday.</div>
        <div className="hidden md:flex gap-8">
          <a href="#" className="text-[13px] font-medium uppercase tracking-[0.1em] text-ink-dim hover:text-ink transition-colors">Memory</a>
          <a href="#" className="text-[13px] font-medium uppercase tracking-[0.1em] text-ink-dim hover:text-ink transition-colors">Integrations</a>
          <a href="#" className="text-[13px] font-medium uppercase tracking-[0.1em] text-ink-dim hover:text-ink transition-colors">Security</a>
        </div>
      </nav>

      {/* Main Interface Container */}
      <main className="flex-1 flex flex-col items-center justify-center px-[60px] text-center relative z-10">
        <div className="relative group cursor-pointer mb-10" onClick={toggleFriday}>
          {/* Subtle Outer Rings for Interaction Feedback */}
          <motion.div 
            animate={getStatusVariant()}
            variants={ringVariants}
            className="absolute inset-[-40px] border border-ink/5 rounded-full"
          />
          
          {/* Main Visualizer Orb */}
          <div className="relative w-60 h-60 sm:w-80 sm:h-80 flex items-center justify-center">
            <motion.div 
              animate={status === 'speaking' ? { scale: [1, 1.05, 1] } : { scale: 1 }}
              transition={{ repeat: Infinity, duration: 2 }}
              className="w-[240px] h-[240px] bg-ink rounded-full shadow-[0_0_80px_rgba(0,0,0,0.05)] flex items-center justify-center overflow-hidden"
            >
              <AnimatePresence mode="wait">
                {status === 'listening' && (
                  <motion.div 
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="flex gap-1 items-end h-8"
                  >
                    {[...Array(5)].map((_, i) => (
                      <motion.div
                        key={i}
                        animate={{ height: [8, 20 + Math.random() * 12, 8] }}
                        transition={{ repeat: Infinity, duration: 0.5, delay: i * 0.1 }}
                        className="w-1 rounded-full bg-white/40"
                      />
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.div>

            {/* Neural Status Badge */}
            <div className="absolute -bottom-5 bg-surface border border-border px-3 py-1.5 rounded-full flex items-center gap-2 shadow-sm">
              <div className={`w-1.5 h-1.5 rounded-full ${isListening ? 'bg-green-500 animate-pulse' : 'bg-red-500'}`} />
              <span className="text-[11px] font-semibold tracking-wider uppercase">
                {isListening ? 'Neural Engine Active' : 'System Standby'}
              </span>
            </div>
          </div>
        </div>

        {/* Dynamic Headings */}
        <h1 className="text-3xl font-normal tracking-tight mb-3">
          {isListening ? '"Friday, how is my day looking?"' : 'At your service.'}
        </h1>
        <p className="text-ink-dim text-lg max-w-[400px] leading-relaxed mb-10">
          {isListening 
            ? "Speak naturally. I'm listening for your voice, not your commands."
            : "Click the orb to initialize FRIDAY and start our conversation."
          }
        </p>

        {/* Speaking Response Display */}
        <AnimatePresence>
          {aiResponse && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="mt-6 p-4 max-w-xl text-ink font-light italic text-xl"
            >
              "{aiResponse}"
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      {/* Listening Instruction Overlay */}
      {isListening && (
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 translate-y-[180px] text-sm italic text-ink-dim opacity-60 pointer-events-none">
          Listening for "Friday"
        </div>
      )}

      {/* Bottom Voice Controls */}
      <div className="absolute bottom-10 left-[60px] right-[60px] flex justify-between items-end z-20">
        <div className="flex flex-col gap-3 items-start">
          <div className="text-[10px] uppercase tracking-[0.15em] text-ink-dim font-bold">Voice Profile</div>
          <div className="flex gap-2">
            {VOICE_OPTIONS.map((voice) => (
              <button
                key={voice.name}
                onClick={() => setSelectedVoice(voice.name)}
                className={`px-4 py-2 border rounded-full text-[12px] transition-all duration-200 ${
                  selectedVoice === voice.name 
                    ? 'bg-ink text-white border-ink' 
                    : 'bg-transparent border-border hover:bg-surface text-ink'
                }`}
              >
                {voice.name}
              </button>
            ))}
          </div>
        </div>

        <div className="text-right flex flex-col items-end">
           <div className="text-2xl font-light mb-1">{status === 'processing' ? '...' : audioLevel > 0.1 ? 'Active' : '14ms'}</div>
           <div className="text-[10px] uppercase tracking-[0.1em] text-ink-dim font-bold">{status === 'speaking' ? 'Friday is speaking' : 'Total Latency'}</div>
        </div>
      </div>

      {/* Simplified Settings Toggle */}
      <button 
        onClick={() => setShowSettings(!showSettings)}
        className="fixed top-10 right-10 p-2 text-ink-dim hover:text-ink z-30 md:hidden"
      >
        <Settings className="w-5 h-5" />
      </button>

      {/* Reuse original Settings Panel logic but with theme colors */}
      <AnimatePresence>
        {showSettings && (
          <motion.div 
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            className="fixed inset-y-0 right-0 w-80 bg-surface border-l border-border z-50 p-8 shadow-2xl"
          >
            {/* ... simplified settings content if needed, but keeping original for functionality ... */}
            <div className="flex items-center justify-between mb-8 text-ink">
              <h2 className="text-xl font-bold uppercase tracking-tight">Settings</h2>
              <button onClick={() => setShowSettings(false)}><Menu className="w-6 h-6 rotate-45" /></button>
            </div>
             {/* Simplified display of voices for mobile/panel */}
             <div className="space-y-4">
               {VOICE_OPTIONS.map(v => (
                 <button 
                    key={v.name} 
                    onClick={() => setSelectedVoice(v.name)}
                    className={`w-full p-4 text-left border rounded-xl ${selectedVoice === v.name ? 'bg-ink text-white' : 'bg-bg text-ink border-border'}`}
                 >
                   {v.name}
                 </button>
               ))}
             </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
