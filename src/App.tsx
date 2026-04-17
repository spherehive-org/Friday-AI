import React, { useEffect, useRef, useState, useCallback } from 'react';
import { GoogleGenAI, Modality } from "@google/genai";
import { Mic, MicOff, Settings, Volume2, VolumeX, Menu, Command, Sparkles, Send, Mic as MicIcon } from 'lucide-react';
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
  const [textInput, setTextInput] = useState('');
  const [micError, setMicError] = useState<string | null>(null);

  const aiRef = useRef<any>(null);
  const sessionRef = useRef<any>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const recognitionRef = useRef<any>(null);
  const audioQueueRef = useRef<Float32Array[]>([]);
  const isPlayingRef = useRef(false);

  // --- Audio Utilities ---

  // Ensure AudioContext is running
  const ensureAudioContext = async () => {
    if (!audioContextRef.current) {
      audioContextRef.current = new AudioContext({ sampleRate: SAMPLE_RATE });
    }
    if (audioContextRef.current.state === 'suspended') {
      await audioContextRef.current.resume();
    }
    return audioContextRef.current;
  };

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
    const ctx = await ensureAudioContext();
    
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
    
    source.onended = () => {
      processAudioQueue();
    };
    source.start();
  };

  // --- AI Initialization ---

  const initFriday = useCallback(async () => {
    if (isInitialized) return;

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
              recognition.stop(); // Stop recognition before starting Live API stream
              startSession();
            }
          }
        };

        recognition.onerror = (err: any) => {
          if (err.error === 'no-speech') return;
          console.error("Speech Recognition Error:", err);
        };
        recognition.onend = () => {
           if (isListening && !sessionRef.current) recognition.start();
        };
        
        recognitionRef.current = recognition;
      }

      setIsInitialized(true);
    } catch (err) {
      console.error("Initialization failed:", err);
    }
  }, [isInitialized, isListening, wakeWordDetected]);


  // --- Session Management ---

  const handleTextSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!textInput.trim()) return;

    if (!sessionRef.current) {
      // If session isn't open, open it first
      setWakeWordDetected(true);
      recognitionRef.current?.stop();
      await startSession();
    }

    // Wait a bit for session to be ready if it was just opened
    setTimeout(() => {
      if (sessionRef.current) {
        sessionRef.current.sendRealtimeInput({
          text: textInput.trim()
        });
        setTextInput('');
      }
    }, 500);
  };

  const startSession = async () => {
    if (!aiRef.current) return;

    try {
      setStatus('listening');
      await ensureAudioContext();
      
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

            if (message.serverContent?.interrupted) {
              audioQueueRef.current = [];
            }
          },
          onerror: (err: any) => console.error("Session error:", err),
          onclose: () => {
            console.log("Friday is offline.");
            stopMicStreaming();
            // Restart wake word recognition if still technically "listening"
            if (isListening) {
              recognitionRef.current?.start();
            }
          }
        },
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: selectedVoice } },
          },
          outputAudioTranscription: {},
          inputAudioTranscription: {},
          systemInstruction: "You are FRIDAY, a highly advanced AI. REPLY ONLY WITH VOICE. Your response will be synthesized into audio, so focus on natural speech patterns. If the user types to you, respond exactly as if they spoke to you. Your knowledge is vast, your tone is professional yet human. Do not include markdown or text-heavy formatting in your response.",
        },
      });

      sessionRef.current = session;
    } catch (err) {
      console.error("Failed to start session:", err);
      setStatus('idle');
      setWakeWordDetected(false);
      if (isListening) recognitionRef.current?.start();
    }
  };

  const startMicStreaming = async () => {
    setMicError(null);
    try {
      // Relaxed constraints to support more devices and environments
      const stream = await navigator.mediaDevices.getUserMedia({ 
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        } 
      });
      micStreamRef.current = stream;

      const audioContext = await ensureAudioContext();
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

    } catch (err: any) {
      console.error("Mic access failed:", err);
      let errorMsg = "Microphone access failed.";
      if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
        errorMsg = "No microphone detected. Please check your connection.";
      } else if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        errorMsg = "Microphone access denied. Please allow camera/mic access in your browser.";
      }
      setMicError(errorMsg);
      stopMicStreaming();
    }
  };

  const stopMicStreaming = () => {
    micStreamRef.current?.getTracks().forEach(t => t.stop());
    micStreamRef.current = null;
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
        {/* Error Messaging */}
        <AnimatePresence>
          {micError && (
            <motion.div
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="mb-8 px-4 py-3 bg-red-50 border border-red-100 rounded-2xl flex items-center gap-3 text-red-600 max-w-md"
            >
              <VolumeX className="w-5 h-5 flex-shrink-0" />
              <p className="text-sm font-medium">{micError}</p>
              <button 
                onClick={() => setMicError(null)}
                className="ml-auto text-[10px] uppercase font-bold tracking-widest opacity-60 hover:opacity-100"
              >
                Dismiss
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="relative group cursor-pointer mb-10" onClick={() => {
          if (isListening && !sessionRef.current) {
            // Manual start if already online but session not active
            setWakeWordDetected(true);
            recognitionRef.current?.stop();
            startSession();
          } else {
            toggleFriday();
          }
        }}>
          {/* Subtle Outer Rings for Interaction Feedback */}
          <motion.div 
            animate={getStatusVariant()}
            variants={ringVariants}
            className="absolute inset-[-40px] border border-ink/5 rounded-full"
          />
          
          {/* Main Visualizer Orb */}
          <div className="relative w-60 h-60 sm:w-80 sm:h-80 flex items-center justify-center">
            {/* Audio Level Ring for Feedback */}
            {isListening && sessionRef.current && (
              <svg className="absolute inset-0 w-full h-full -rotate-90 pointer-events-none z-0">
                <circle
                  cx="50%"
                  cy="50%"
                  r="48%"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeDasharray="100 100"
                  strokeDashoffset={100 - (audioLevel * 300)}
                  className="text-ink/10 transition-all duration-75"
                />
              </svg>
            )}

            <motion.div 
              animate={status === 'speaking' ? { scale: [1, 1.05, 1] } : { scale: 1 }}
              transition={{ repeat: Infinity, duration: 2 }}
              className="w-[240px] h-[240px] bg-ink rounded-full shadow-[0_0_80px_rgba(0,0,0,0.05)] flex items-center justify-center overflow-hidden"
            >
              <AnimatePresence mode="wait">
                {status === 'listening' ? (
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
                ) : (
                   <motion.div 
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 0.2 }}
                    className="w-full h-full bg-gradient-to-tr from-white/20 to-transparent"
                   />
                )}
              </AnimatePresence>
            </motion.div>

            {/* Neural Status Badge */}
            <div className="absolute -bottom-5 bg-surface border border-border px-3 py-1.5 rounded-full flex items-center gap-2 shadow-sm">
              <div className={`w-1.5 h-1.5 rounded-full ${isListening ? 'bg-green-500 animate-pulse' : 'bg-red-500'}`} />
              <span className="text-[11px] font-semibold tracking-wider uppercase">
                {isListening ? (sessionRef.current ? 'Neural Link Active' : 'Neural Engine Ready') : 'System Standby'}
              </span>
            </div>
          </div>
        </div>

        {/* Dynamic Headings */}
        <h1 className="text-3xl font-normal tracking-tight mb-3">
          {isListening ? (sessionRef.current ? '"Tell me anything."' : '"Friday, alert me."') : 'At your service.'}
        </h1>
        
        {/* Text Input Interface */}
        <div className="w-full max-w-md mt-4 relative">
          <form onSubmit={handleTextSubmit} className="relative">
            <input 
              type="text"
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              placeholder={isListening ? "Type a message..." : "Initialize system first"}
              disabled={!isListening}
              className="w-full bg-surface border border-border rounded-full py-4 px-6 text-sm focus:outline-none focus:border-ink transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            />
            <button 
              type="submit"
              disabled={!isListening || !textInput.trim()}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-2 hover:bg-ink hover:text-white rounded-full transition-all disabled:opacity-0"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </div>

        {/* Speaking Response Display */}
        <AnimatePresence>
          {aiResponse && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="mt-10 p-4 max-w-xl text-ink font-light italic text-xl leading-relaxed"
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
