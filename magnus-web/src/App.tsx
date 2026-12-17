import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArrowRight,
  Clock,
  Cloud,
  Download,
  Ear,
  EarOff,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Keyboard,
  Lock,
  Mic,
  Paperclip,
  Presentation,
  ShieldAlert,
  Trash2,
  Unlock,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { JarvisSphere, type MagnusMode } from './components/JarvisSphere';

interface ChatMessage {
  id: string;
  sender: 'USER' | 'MAGNUS';
  text: string;
  timestamp: string;
}

type FileKind = 'PDF' | 'PPTX' | 'DOCX' | 'XLSX' | 'CSV';

interface MagnusDisplay {
  kind: 'WEATHER' | 'ANSWER' | 'IMAGE' | 'FILE' | 'LINK';
  title: string;
  subtitle?: string;
  body?: string;
  url?: string | null;
  label?: string | null;
}

interface MagnusAction {
  type: 'OPEN_URL' | 'TIMER' | 'APP_LAUNCHED' | 'CALL_PHONE' | 'SHOW_IMAGE' | 'DOWNLOAD_FILE';
  fileKind?: FileKind;
  url?: string;
  phone?: string;
  seconds?: number;
  label?: string;
  dataUrl?: string;
  filename?: string;
}

interface AttachedFile {
  name: string;
  mimeType: string;
  base64: string;
}

const MODES: { id: MagnusMode; label: string }[] = [
  { id: 'IDLE', label: 'IDLE' },
  { id: 'LISTENING', label: 'LISTEN' },
  { id: 'THINKING', label: 'THINK' },
  { id: 'SPEAKING', label: 'SPEAK' },
];

const SERVER_URL = import.meta.env.VITE_API_URL || '';

const isMobileDevice = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

export function App() {
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [passcode, setPasscode] = useState('');
  const [authError, setAuthError] = useState('');
  const [isListeningAuth, setIsListeningAuth] = useState(false);
  const [cloudSynced, setCloudSynced] = useState(false);
  const [preferredName, setPreferredName] = useState('Sir');

  const [mode, setMode] = useState<MagnusMode>('IDLE');
  const [inputOpen, setInputOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [wakeWordEnabled, setWakeWordEnabled] = useState(false);
  const [wakeAwaitingCommand, setWakeAwaitingCommand] = useState(false);
  const [commandText, setCommandText] = useState('');
  const [attachedFile, setAttachedFile] = useState<AttachedFile | null>(null);
  const [displayCard, setDisplayCard] = useState<MagnusDisplay | null>(null);
  const [artifact, setArtifact] = useState<{
    kind: 'IMAGE' | FileKind;
    dataUrl: string;
    filename: string;
    label: string;
  } | null>(null);
  const [caption, setCaption] = useState('At your command. What are we creating today?');
  const [savedFacts, setSavedFacts] = useState<string[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'init-1',
      sender: 'MAGNUS',
      text: 'At your command. What are we creating today?',
      timestamp: 'Session Online',
    },
  ]);

  const [timerSecondsLeft, setTimerSecondsLeft] = useState<number | null>(null);
  const [timerLabel, setTimerLabel] = useState<string>('Focus Timer');

  const inputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<any>(null);
  const wakeRecognitionRef = useRef<any>(null);
  const wakeActiveRef = useRef(false);
  const wakeAwaitingRef = useRef(false);
  const wakeTimeoutRef = useRef<number | null>(null);
  const modeRef = useRef<MagnusMode>('IDLE');
  const audioCtxRef = useRef<AudioContext | null>(null);
  const passcodeRef = useRef<string>('');

  useEffect(() => {
    passcodeRef.current = passcode;
  }, [passcode]);

  useEffect(() => {
    wakeActiveRef.current = wakeWordEnabled;
  }, [wakeWordEnabled]);

  useEffect(() => {
    wakeAwaitingRef.current = wakeAwaitingCommand;
  }, [wakeAwaitingCommand]);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isUnlocked) return;
      if (e.key === '/' && !inputOpen && document.activeElement !== inputRef.current) {
        e.preventDefault();
        setInputOpen(true);
      } else if (e.key === 'Escape') {
        setInputOpen(false);
        setHistoryOpen(false);
        setArtifact(null);
        setDisplayCard(null);
        window.speechSynthesis?.cancel();
        setMode('IDLE');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [inputOpen, isUnlocked]);

  useEffect(() => {
    if (inputOpen && isUnlocked) {
      setTimeout(() => inputRef.current?.focus(), 40);
    }
  }, [inputOpen, isUnlocked]);

  const playWakeChime = useCallback(() => {
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioCtx();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        ctx.resume();
      }

      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(660, now);
      osc.frequency.exponentialRampToValueAtTime(1046, now + 0.16);

      gain.gain.setValueAtTime(0.32, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.25);
    } catch {}
  }, []);

  const speakReply = useCallback(
    (text: string) => {
      if (!voiceEnabled || !('speechSynthesis' in window)) {
        setMode('SPEAKING');
        setTimeout(() => setMode('IDLE'), Math.min(5000, Math.max(2200, text.length * 45)));
        return;
      }

      window.speechSynthesis.cancel();
      const cleanText = text.replace(/[*#_`]/g, '');
      const utterance = new SpeechSynthesisUtterance(cleanText);
      const voices = window.speechSynthesis.getVoices();
      const preferredVoice =
        voices.find((v) => v.name.includes('Daniel') || v.name.includes('Google UK English Male')) ||
        voices.find((v) => v.lang.startsWith('en'));

      if (preferredVoice) utterance.voice = preferredVoice;
      utterance.rate = 1.03;
      utterance.pitch = 0.94;

      utterance.onstart = () => setMode('SPEAKING');
      utterance.onend = () => setMode('IDLE');
      utterance.onerror = () => setMode('IDLE');

      window.speechSynthesis.speak(utterance);
    },
    [voiceEnabled]
  );

  useEffect(() => {
    if (timerSecondsLeft === null) return;
    if (timerSecondsLeft <= 0) {
      setTimerSecondsLeft(null);
      const doneMsg = `${timerLabel} complete, ${preferredName}.`;
      setCaption(doneMsg);
      speakReply(doneMsg);
      return;
    }
    const id = setTimeout(() => {
      setTimerSecondsLeft((prev) => (prev !== null ? prev - 1 : null));
    }, 1000);
    return () => clearTimeout(id);
  }, [timerSecondsLeft, timerLabel, preferredName, speakReply]);

  const formatTimer = (totalSecs: number) => {
    const m = Math.floor(totalSecs / 60)
      .toString()
      .padStart(2, '0');
    const s = (totalSecs % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  const triggerDownload = (dataUrl: string, filename: string) => {
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleMagnusAction = (action?: MagnusAction | null) => {
    if (!action) return;
    if (action.type === 'CALL_PHONE' && action.phone) {
      const link = document.createElement('a');
      link.href = `tel:${action.phone}`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } else if (action.type === 'OPEN_URL' && action.url) {
      window.open(action.url, '_blank', 'noopener,noreferrer');
    } else if (action.type === 'TIMER' && action.seconds) {
      setTimerLabel(action.label || 'Focus Timer');
      setTimerSecondsLeft(action.seconds);
    } else if (action.type === 'SHOW_IMAGE' && action.dataUrl) {
      setArtifact({
        kind: 'IMAGE',
        dataUrl: action.dataUrl,
        filename: action.filename || 'magnus-visual.svg',
        label: action.label || 'Generated Visual',
      });
    } else if (action.type === 'DOWNLOAD_FILE' && action.dataUrl) {
      const kind: FileKind = action.fileKind || 'PDF';
      const fname = action.filename || `magnus-export.${kind.toLowerCase()}`;
      setArtifact({
        kind,
        dataUrl: action.dataUrl,
        filename: fname,
        label: action.label || `Synthesized ${kind}`,
      });
      triggerDownload(action.dataUrl, fname);
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 15 * 1024 * 1024) {
      setCaption('File exceeds 15MB limit. Please attach a smaller PDF or image.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const base64 = result.split(',')[1] || '';
      setAttachedFile({
        name: file.name,
        mimeType: file.type || 'application/pdf',
        base64,
      });
      setInputOpen(true);
      setCaption(`Attached "${file.name}". Ask a question or press Enter to analyze.`);
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const verifyUnlock = async (candidateCode: string) => {
    const cleanCode = candidateCode.trim();
    if (!cleanCode) return;
    setAuthError('');

    try {
      const res = await fetch(`${SERVER_URL}/api/unlock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: cleanCode }),
      });
      const data = await res.json();

      if (res.ok && data.unlocked) {
        const title = data.preferredName || data.memory?.preferredName || 'Sir';
        passcodeRef.current = cleanCode;
        setPasscode(cleanCode);
        setIsUnlocked(true);
        setCloudSynced(Boolean(data.cloudConnected));
        setPreferredName(title);

        if (data.memory?.messages?.length) {
          setMessages(data.memory.messages);
        }
        if (data.memory?.facts) {
          setSavedFacts(data.memory.facts);
        }

        const greetingText = data.cloudConnected
          ? `At your command, ${title}. Firestore cloud memory synced.`
          : `At your command, ${title}. Neural and memory systems online.`;
        setCaption(greetingText);
        speakReply(greetingText);
      } else {
        setAuthError(data.error || 'Voice or passcode unrecognized. Access denied.');
      }
    } catch {
      setAuthError('Cannot reach MAGNUS Server. Ensure backend is running on port 3001.');
    }
  };

  const triggerVoiceUnlock = () => {
    const SpeechRecognition =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

    if (!SpeechRecognition) {
      setAuthError('Voice recognition unsupported in this browser. Type passcode below.');
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = 'en-IN';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    setIsListeningAuth(true);
    setAuthError('');
    setMode('LISTENING');

    recognition.onresult = (event: any) => {
      const transcript = event.results[0][0].transcript;
      passcodeRef.current = transcript;
      setPasscode(transcript);
      verifyUnlock(transcript);
    };

    recognition.onerror = () => {
      setIsListeningAuth(false);
      setMode('IDLE');
      setAuthError('Voice signal unclear. Try speaking again or type passcode.');
    };

    recognition.onend = () => {
      setIsListeningAuth(false);
      setMode('IDLE');
    };

    recognition.start();
  };

  const executeDirective = useCallback(
    async (rawText: string, fileOverride?: AttachedFile | null) => {
      const trimmed = rawText.trim();
      const fileToSend = fileOverride !== undefined ? fileOverride : attachedFile;
      if (!trimmed && !fileToSend) return;

      const displayMsg = fileToSend
        ? `[${fileToSend.name}] ${trimmed || 'Analyze this document'}`
        : trimmed;

      const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setMessages((prev) => [
        ...prev,
        { id: `u-${Date.now()}`, sender: 'USER', text: displayMsg, timestamp: now },
      ]);
      setCommandText('');
      setAttachedFile(null);
      setInputOpen(false);
      setMode('THINKING');
      setCaption(
        fileToSend ? `Analyzing "${fileToSend.name}"...` : `Processing: "${trimmed}"...`
      );

      try {
        const res = await fetch(`${SERVER_URL}/api/chat`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-magnus-passcode': passcodeRef.current,
          },
          body: JSON.stringify({
            message: trimmed,
            attachment: fileToSend,
            platform: isMobileDevice() ? 'mobile' : 'desktop',
          }),
        });

        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Neural core error');

        setCaption(data.reply);
        setDisplayCard(data.display || null);

        if (data.memory?.preferredName) {
          setPreferredName(data.memory.preferredName);
        }
        if (data.memory?.messages) {
          setMessages(data.memory.messages);
        }
        if (data.memory?.facts) {
          setSavedFacts(data.memory.facts);
        }

        handleMagnusAction(data.action);
        speakReply(data.reply);
      } catch (err: any) {
        setCaption(err?.message || 'Unable to reach MAGNUS Neural Core.');
        setMode('IDLE');
      }
    },
    [attachedFile, speakReply]
  );

  // Hands-Free "Hey MAGNUS" Continuous Wake-Word Engine (Self-Healing Loop)
  useEffect(() => {
    const SpeechRecognition =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

    if (!isUnlocked || !wakeWordEnabled || !SpeechRecognition) {
      if (wakeTimeoutRef.current) {
        window.clearTimeout(wakeTimeoutRef.current);
        wakeTimeoutRef.current = null;
      }
      if (wakeRecognitionRef.current) {
        try {
          wakeRecognitionRef.current.abort();
        } catch {}
        wakeRecognitionRef.current = null;
      }
      setWakeAwaitingCommand(false);
      return;
    }

    let disposed = false;

    const createAndStartListener = () => {
      if (disposed || !wakeActiveRef.current) return;
      if (modeRef.current === 'SPEAKING' || modeRef.current === 'THINKING') return;

      try {
        wakeRecognitionRef.current?.abort();
      } catch {}

      const recognition = new SpeechRecognition();
      recognition.lang = 'en-IN';
      recognition.continuous = true;
      recognition.interimResults = false;

      recognition.onresult = (event: any) => {
        if (modeRef.current === 'SPEAKING') return;

        const lastResult = event.results[event.results.length - 1];
        if (!lastResult || !lastResult.isFinal) return;

        const transcript = lastResult[0].transcript.trim();
        const lower = transcript.toLowerCase();

        if (wakeAwaitingRef.current) {
          if (wakeTimeoutRef.current) {
            window.clearTimeout(wakeTimeoutRef.current);
            wakeTimeoutRef.current = null;
          }
          setWakeAwaitingCommand(false);
          setMode('IDLE');
          if (transcript) {
            executeDirective(transcript);
          }
          return;
        }

        const wakeMatch = lower.match(/^(?:hey\s+|ok\s+|hi\s+|yo\s+)?magnus[\s,!?]*(.*)$/i);
        if (wakeMatch) {
          const inlineCommand = (wakeMatch[1] || '').trim();
          playWakeChime();

          if (inlineCommand.length > 1) {
            setMode('IDLE');
            executeDirective(inlineCommand);
          } else {
            setWakeAwaitingCommand(true);
            setMode('LISTENING');
            setCaption(`Listening, ${preferredName}...`);

            if (wakeTimeoutRef.current) {
              window.clearTimeout(wakeTimeoutRef.current);
            }
            wakeTimeoutRef.current = window.setTimeout(() => {
              if (wakeAwaitingRef.current) {
                setWakeAwaitingCommand(false);
                setMode('IDLE');
                setCaption(`Standby — Say "Hey MAGNUS" anytime, ${preferredName}.`);
              }
            }, 8000);
          }
        }
      };

      recognition.onend = () => {
        if (!disposed && wakeActiveRef.current) {
          window.setTimeout(() => {
            if (!disposed && wakeActiveRef.current && modeRef.current === 'IDLE') {
              createAndStartListener();
            }
          }, 400);
        }
      };

      recognition.onerror = () => {
        if (!disposed && wakeActiveRef.current) {
          window.setTimeout(() => {
            if (!disposed && wakeActiveRef.current && modeRef.current === 'IDLE') {
              createAndStartListener();
            }
          }, 700);
        }
      };

      wakeRecognitionRef.current = recognition;
      try {
        recognition.start();
      } catch {}
    };

    createAndStartListener();

    const heartbeatId = window.setInterval(() => {
      if (
        !disposed &&
        wakeActiveRef.current &&
        modeRef.current === 'IDLE' &&
        !wakeAwaitingRef.current
      ) {
        try {
          wakeRecognitionRef.current?.start();
        } catch {}
      }
    }, 2500);

    return () => {
      disposed = true;
      window.clearInterval(heartbeatId);
      if (wakeTimeoutRef.current) {
        window.clearTimeout(wakeTimeoutRef.current);
        wakeTimeoutRef.current = null;
      }
      try {
        wakeRecognitionRef.current?.abort();
      } catch {}
      wakeRecognitionRef.current = null;
    };
  }, [isUnlocked, wakeWordEnabled, preferredName, executeDirective, playWakeChime]);

  const handleClearMemory = async () => {
    try {
      const res = await fetch(`${SERVER_URL}/api/memory/clear`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-magnus-passcode': passcodeRef.current,
        },
      });
      const data = await res.json();
      if (res.ok && data.memory) {
        setMessages(data.memory.messages);
        setSavedFacts(data.memory.facts || []);
        setDisplayCard(null);
        setCaption(`Cloud memory banks purged, ${preferredName}.`);
      }
    } catch {
      setCaption('Failed to clear memory archive.');
    }
  };

  const handleSendCommand = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    executeDirective(commandText, attachedFile);
  };

  const toggleMic = () => {
    if (mode === 'LISTENING') {
      if (wakeTimeoutRef.current) {
        window.clearTimeout(wakeTimeoutRef.current);
        wakeTimeoutRef.current = null;
      }
      try {
        recognitionRef.current?.stop();
      } catch {}
      setWakeAwaitingCommand(false);
      setMode('IDLE');
      setCaption(`At your command, ${preferredName}. What are we creating today?`);
      return;
    }

    const SpeechRecognition =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

    if (!SpeechRecognition) {
      setCaption('Voice recognition is unsupported in this browser. Use Chrome or Edge.');
      return;
    }

    const wasWakeActive = wakeActiveRef.current;
    if (wakeRecognitionRef.current) {
      wakeActiveRef.current = false;
      try {
        wakeRecognitionRef.current.abort();
      } catch {}
    }

    window.speechSynthesis?.cancel();
    setMode('LISTENING');
    setCaption('Listening...');

    window.setTimeout(() => {
      const recognition = new SpeechRecognition();
      recognition.lang = 'en-IN';
      recognition.interimResults = true;
      recognition.continuous = false;

      let gotFinal = false;

      recognition.onresult = (event: any) => {
        const transcript = Array.from(event.results)
          .map((r: any) => r[0].transcript)
          .join('');
        setCaption(transcript);

        if (event.results[0].isFinal) {
          gotFinal = true;
          executeDirective(transcript);
        }
      };

      recognition.onerror = (event: any) => {
        if (event.error === 'aborted') return;
        setMode('IDLE');
        if (event.error === 'not-allowed') {
          setCaption('Mic permission blocked. Allow microphone access in browser address bar.');
        } else if (event.error === 'no-speech') {
          setCaption('No speech detected. Tap mic and speak closer.');
        } else {
          setCaption(`Voice error (${event.error}). Try again or press / to type.`);
        }
      };

      recognition.onend = () => {
        if (!gotFinal) {
          setMode((prev) => (prev === 'LISTENING' ? 'IDLE' : prev));
        }
        if (wasWakeActive && wakeWordEnabled) {
          wakeActiveRef.current = true;
          try {
            wakeRecognitionRef.current?.start();
          } catch {}
        }
      };

      recognitionRef.current = recognition;
      try {
        recognition.start();
      } catch {
        setMode('IDLE');
        setCaption('Mic busy. Wait a second and tap again.');
      }
    }, 150);
  };

  const renderArtifactIcon = (kind: 'IMAGE' | FileKind) => {
    if (kind === 'IMAGE') return <ImageIcon className="w-4 h-4" />;
    if (kind === 'PPTX') return <Presentation className="w-4 h-4" />;
    if (kind === 'XLSX' || kind === 'CSV') return <FileSpreadsheet className="w-4 h-4" />;
    return <FileText className="w-4 h-4" />;
  };

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#08090C] select-none">
      <JarvisSphere mode={mode} />

      {/* Top HUD Bar */}
      <header className="fixed top-0 left-0 right-0 z-20 flex items-center justify-between px-7 py-6 pointer-events-none">
        <div className="flex items-center gap-3.5 pointer-events-auto">
          <div className="relative flex items-center justify-center w-10 h-10">
            <svg viewBox="0 0 44 44" className="w-10 h-10 drop-shadow-[0_0_12px_rgba(245,166,35,0.45)]">
              <polygon
                points="22,2 40,12 40,32 22,42 4,32 4,12"
                fill="rgba(245,166,35,0.08)"
                stroke="#F5A623"
                strokeWidth="1.5"
              />
              <polygon
                points="22,6.5 36,14.5 36,29.5 22,37.5 8,29.5 8,14.5"
                fill="none"
                stroke="rgba(245,166,35,0.45)"
                strokeWidth="1"
              />
              <circle cx="22" cy="22" r="3.5" fill="#FFF3D1" />
            </svg>
          </div>
          <span className="text-[15px] font-semibold tracking-[0.38em] uppercase bg-gradient-to-r from-[#FFF3D1] via-[#F5A623] to-[#C98216] bg-clip-text text-transparent">
            MAGNUS
          </span>
          {isUnlocked && cloudSynced && (
            <span
              title="Firebase Firestore Cloud Synced"
              className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#F5A623]/10 border border-[#F5A623]/30 text-[10px] tracking-widest uppercase text-[#F5A623]"
            >
              <Cloud className="w-3 h-3" /> Cloud
            </span>
          )}
        </div>

        {/* Active Focus Timer Pill */}
        {isUnlocked && timerSecondsLeft !== null && (
          <div className="pointer-events-auto flex items-center gap-2.5 px-4 py-1.5 rounded-full bg-[#111319]/90 backdrop-blur-xl border border-[#F5A623]/50 shadow-[0_0_20px_rgba(245,166,35,0.28)]">
            <Clock className="w-3.5 h-3.5 text-[#F5A623] animate-pulse" />
            <span className="text-xs font-mono font-semibold tracking-wider text-[#FFF3D1]">
              {formatTimer(timerSecondsLeft)}
            </span>
            <button
              type="button"
              onClick={() => setTimerSecondsLeft(null)}
              title="Cancel Timer"
              className="text-[#8E929F] hover:text-red-400 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Top-Right Controls */}
        {isUnlocked && (
          <div className="flex items-center gap-2.5 pointer-events-auto">
            <button
              type="button"
              onClick={() => {
                setWakeWordEnabled((prev) => {
                  const next = !prev;
                  if (next) playWakeChime();
                  setCaption(
                    next
                      ? `Hands-free standby active. Say "Hey MAGNUS" anytime, ${preferredName}.`
                      : 'Hands-free wake-word standby disabled.'
                  );
                  return next;
                });
              }}
              title={
                wakeWordEnabled
                  ? 'Hands-Free "Hey MAGNUS" Active (Click to Disable)'
                  : 'Enable Hands-Free "Hey MAGNUS" Wake Word'
              }
              className={`flex items-center justify-center w-10 h-10 rounded-full border transition-all duration-200 cursor-pointer ${
                wakeWordEnabled
                  ? 'bg-[#F5A623]/20 border-[#F5A623] text-[#FFF3D1] shadow-[0_0_16px_rgba(245,166,35,0.45)]'
                  : 'bg-white/[0.03] border-[#F5A623]/25 text-[#F5A623]/80 hover:text-[#F5A623] hover:border-[#F5A623]/60 hover:bg-[#F5A623]/10'
              }`}
            >
              {wakeWordEnabled ? <Ear className="w-4 h-4" /> : <EarOff className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => {
                window.speechSynthesis?.cancel();
                setVoiceEnabled((prev) => !prev);
              }}
              title={voiceEnabled ? 'Mute Voice Output' : 'Enable Voice Output'}
              className="flex items-center justify-center w-10 h-10 rounded-full bg-white/[0.03] border border-[#F5A623]/25 text-[#F5A623]/80 hover:text-[#F5A623] hover:border-[#F5A623]/60 hover:bg-[#F5A623]/10 transition-all duration-200 cursor-pointer"
            >
              {voiceEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => setHistoryOpen((prev) => !prev)}
              title="Cloud Memory Archive"
              className="flex items-center justify-center w-10 h-10 rounded-full bg-white/[0.03] border border-[#F5A623]/25 text-[#F5A623]/80 hover:text-[#F5A623] hover:border-[#F5A623]/60 hover:bg-[#F5A623]/10 transition-all duration-200 cursor-pointer"
            >
              <Archive className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                window.speechSynthesis?.cancel();
                setWakeWordEnabled(false);
                setWakeAwaitingCommand(false);
                passcodeRef.current = '';
                setIsUnlocked(false);
                setPasscode('');
                setInputOpen(false);
                setHistoryOpen(false);
                setArtifact(null);
                setDisplayCard(null);
                setMode('IDLE');
              }}
              title="Lock MAGNUS"
              className="flex items-center justify-center w-10 h-10 rounded-full bg-white/[0.03] border border-red-500/30 text-red-400/80 hover:text-red-300 hover:border-red-400/60 hover:bg-red-500/10 transition-all duration-200 cursor-pointer"
            >
              <Lock className="w-4 h-4" />
            </button>
          </div>
        )}
      </header>

      {/* Voice + Typed Passcode Gate */}
      {!isUnlocked ? (
        <div className="fixed inset-0 z-20 flex flex-col items-center justify-center px-4">
          <div className="w-full max-w-sm p-7 rounded-3xl bg-[#101218]/85 backdrop-blur-2xl border border-[#F5A623]/30 shadow-[0_0_50px_rgba(245,166,35,0.16)] text-center space-y-5">
            <div className="mx-auto flex items-center justify-center w-12 h-12 rounded-full bg-[#F5A623]/12 border border-[#F5A623]/45 text-[#F5A623] shadow-[0_0_20px_rgba(245,166,35,0.25)]">
              <Lock className="w-5 h-5" />
            </div>

            <div>
              <h2 className="text-xs font-semibold tracking-[0.3em] uppercase text-[#F5A623]">
                Identity Verification
              </h2>
              <p className="text-[13px] text-[#8E929F] mt-1.5">
                Speak your secret passphrase or enter passcode
              </p>
            </div>

            <button
              type="button"
              onClick={triggerVoiceUnlock}
              className={`w-full py-3 rounded-full text-xs font-semibold tracking-[0.2em] uppercase flex items-center justify-center gap-2 transition-all duration-200 cursor-pointer ${
                isListeningAuth
                  ? 'bg-[#FFF3D1] text-[#08090C] shadow-[0_0_28px_rgba(245,166,35,0.85)] animate-pulse'
                  : 'bg-gradient-to-r from-[#FFD173] via-[#F5A623] to-[#C87D10] text-[#08090C] shadow-[0_0_20px_rgba(245,166,35,0.4)] hover:shadow-[0_0_28px_rgba(245,166,35,0.65)]'
              }`}
            >
              <Mic className="w-4 h-4 stroke-[2.2]" />
              {isListeningAuth ? 'Listening...' : 'Speak Passphrase'}
            </button>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                verifyUnlock(passcode);
              }}
              className="flex items-center h-[46px] pl-4 pr-1.5 rounded-full bg-white/[0.04] border border-[#F5A623]/30 focus-within:border-[#F5A623] transition-colors"
            >
              <input
                type="password"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="Or type passcode..."
                className="flex-1 bg-transparent text-[13px] text-[#F4EFE6] placeholder-[#8E929F] focus:outline-none"
              />
              <button
                type="submit"
                className="px-4 py-1.5 rounded-full bg-[#F5A623]/20 border border-[#F5A623]/60 text-[#F5A623] hover:bg-[#F5A623] hover:text-[#08090C] text-[11px] font-semibold tracking-wider uppercase flex items-center gap-1 transition-all cursor-pointer"
              >
                <Unlock className="w-3.5 h-3.5" /> Unlock
              </button>
            </form>

            {authError && (
              <div className="flex items-center justify-center gap-2 text-xs text-red-400 bg-red-950/40 border border-red-500/30 py-2 px-3 rounded-2xl">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>{authError}</span>
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Generated Visual / Document Artifact Viewer Card */}
          {artifact && (
            <div className="fixed inset-0 z-30 flex items-center justify-center px-4 bg-black/60 backdrop-blur-sm">
              <div className="w-full max-w-md p-5 rounded-3xl bg-[#101218]/95 border border-[#F5A623]/40 shadow-[0_0_50px_rgba(245,166,35,0.22)] space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-semibold tracking-[0.2em] uppercase text-[#F5A623]">
                    {renderArtifactIcon(artifact.kind)}
                    <span className="truncate max-w-[240px]">{artifact.label}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setArtifact(null)}
                    className="p-1.5 rounded-full text-[#8E929F] hover:text-[#F4EFE6] cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {artifact.kind === 'IMAGE' ? (
                  <img
                    src={artifact.dataUrl}
                    alt={artifact.label}
                    className="w-full max-h-80 object-contain rounded-2xl border border-white/10 bg-black/40"
                  />
                ) : (
                  <div className="p-6 rounded-2xl bg-white/[0.03] border border-[#F5A623]/25 text-center space-y-2">
                    <div className="w-10 h-10 mx-auto flex items-center justify-center rounded-full bg-[#F5A623]/15 text-[#F5A623]">
                      {renderArtifactIcon(artifact.kind)}
                    </div>
                    <p className="text-sm font-medium text-[#F4EFE6]">{artifact.filename}</p>
                    <p className="text-xs text-[#8E929F]">
                      {artifact.kind} Artifact Synthesized & Ready
                    </p>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => triggerDownload(artifact.dataUrl, artifact.filename)}
                  className="w-full py-2.5 rounded-full bg-gradient-to-r from-[#FFD173] via-[#F5A623] to-[#C87D10] text-[#08090C] text-xs font-semibold tracking-[0.18em] uppercase flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  Download {artifact.kind === 'IMAGE' ? 'Visual' : artifact.kind}
                </button>
              </div>
            </div>
          )}

          {/* Bottom Spatial HUD Dock */}
          <div className="fixed bottom-8 left-0 right-0 z-20 flex flex-col items-center px-4 pointer-events-none">
            {displayCard ? (
              <div className="mb-4 w-full max-w-2xl px-5 py-3.5 rounded-3xl bg-[#101218]/92 backdrop-blur-xl border border-[#F5A623]/35 shadow-[0_8px_32px_rgba(0,0,0,0.7)] pointer-events-auto">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    {displayCard.subtitle && (
                      <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-[#F5A623]">
                        {displayCard.subtitle}
                      </p>
                    )}
                    <h3 className="text-sm font-semibold text-[#FFF3D1]">{displayCard.title}</h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDisplayCard(null)}
                    className="p-1 rounded-full text-[#8E929F] hover:text-[#F4EFE6] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                {displayCard.kind === 'IMAGE' && displayCard.url && (
                  <img
                    src={displayCard.url}
                    alt={displayCard.title}
                    className="mt-2 max-h-48 w-full rounded-2xl border border-white/10 bg-black/40 object-contain"
                  />
                )}
                {displayCard.body && (
                  <p className="mt-1.5 whitespace-pre-line text-xs leading-relaxed text-[#E4E0D8]">
                    {displayCard.body}
                  </p>
                )}
                {displayCard.kind === 'FILE' && displayCard.url && (
                  <button
                    type="button"
                    onClick={() => triggerDownload(displayCard.url!, displayCard.title)}
                    className="mt-2.5 inline-flex items-center gap-1.5 rounded-full border border-[#F5A623]/50 bg-[#F5A623]/15 px-3.5 py-1 text-[11px] font-semibold text-[#FFF3D1] hover:bg-[#F5A623]/25 cursor-pointer"
                  >
                    <Download className="w-3 h-3" /> Download {displayCard.title}
                  </button>
                )}
                {displayCard.kind === 'LINK' && displayCard.url && (
                  <a
                    href={displayCard.url}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-2.5 inline-block rounded-full border border-[#F5A623]/50 bg-[#F5A623]/15 px-3.5 py-1 text-[11px] font-semibold text-[#FFF3D1] hover:bg-[#F5A623]/25"
                  >
                    Open {displayCard.label || displayCard.title}
                  </a>
                )}
              </div>
            ) : (
              <div className="mb-4 max-w-2xl max-h-36 overflow-y-auto px-6 py-2.5 rounded-3xl bg-[#111319]/85 backdrop-blur-xl border border-white/[0.08] shadow-[0_8px_32px_rgba(0,0,0,0.65)] text-center pointer-events-auto">
                <p className="text-[14px] font-normal tracking-wide text-[#F4EFE6]/95 leading-relaxed">
                  {caption}
                </p>
              </div>
            )}

            {/* Attached PDF / Image Pill */}
            {attachedFile && (
              <div className="mb-2.5 flex items-center gap-2 px-3.5 py-1 rounded-full bg-[#101218]/90 border border-[#F5A623]/50 text-xs text-[#FFF3D1] pointer-events-auto">
                <FileText className="w-3.5 h-3.5 text-[#F5A623]" />
                <span className="truncate max-w-[220px]">{attachedFile.name}</span>
                <button
                  type="button"
                  onClick={() => setAttachedFile(null)}
                  className="text-[#8E929F] hover:text-red-400 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <div
              className={`w-full max-w-[540px] transition-all duration-300 ease-out overflow-hidden ${
                inputOpen
                  ? 'max-h-20 opacity-100 mb-4 scale-100 pointer-events-auto'
                  : 'max-h-0 opacity-0 mb-0 scale-95 pointer-events-none'
              }`}
            >
              <form
                onSubmit={handleSendCommand}
                className="magnus-input flex items-center w-full h-[50px] pl-3 pr-2 rounded-full bg-[#101218]/90 backdrop-blur-2xl border border-[#F5A623] shadow-[0_0_0_1px_rgba(245,166,35,0.45),0_0_24px_rgba(245,166,35,0.22)]"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/pdf,image/*"
                  onChange={handleFileSelect}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title="Attach PDF or Image for Analysis"
                  className="flex items-center justify-center w-8 h-8 mr-1 rounded-full text-[#F5A623]/80 hover:text-[#F5A623] hover:bg-[#F5A623]/10 transition-colors cursor-pointer shrink-0"
                >
                  <Paperclip className="w-4 h-4" />
                </button>
                <input
                  ref={inputRef}
                  type="text"
                  value={commandText}
                  onChange={(e) => setCommandText(e.target.value)}
                  placeholder="Create PDF, PPT, Word, Excel, CSV, image, or attach PDF..."
                  className="flex-1 bg-transparent text-[14px] text-[#F4EFE6] placeholder-[#8E929F] border-none focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setInputOpen(false)}
                  title="Close (Esc)"
                  className="flex items-center justify-center w-7 h-7 mr-1 rounded-full text-[#8E929F] hover:text-[#F4EFE6] transition-colors cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
                <button
                  type="submit"
                  title="Send Command"
                  className="flex items-center justify-center w-[34px] h-[34px] rounded-full bg-[#F5A623]/22 border border-[#F5A623]/75 text-[#F5A623] hover:bg-[#F5A623] hover:text-[#08090C] shadow-[0_0_12px_rgba(245,166,35,0.35)] transition-all duration-200 cursor-pointer shrink-0"
                >
                  <ArrowRight className="w-4 h-4 stroke-[2.5]" />
                </button>
              </form>
            </div>

            <div className="flex items-center gap-4 pointer-events-auto">
              <div className="flex items-center p-1.5 rounded-full bg-[#111319]/85 backdrop-blur-xl border border-white/[0.08] shadow-[0_8px_28px_rgba(0,0,0,0.6)]">
                {MODES.map((m) => {
                  const active = mode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setMode(m.id)}
                      className={`px-4 py-1.5 rounded-full text-[11px] font-semibold tracking-[0.18em] transition-all duration-200 cursor-pointer ${
                        active
                          ? 'bg-[#F5A623]/18 text-[#F5A623] border border-[#F5A623]/60 shadow-[0_0_14px_rgba(245,166,35,0.28)]'
                          : 'text-[#8E929F] hover:text-[#F4EFE6] border border-transparent'
                      }`}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={toggleMic}
                title="Voice Command"
                className={`flex items-center justify-center w-[56px] h-[56px] rounded-full transition-all duration-200 cursor-pointer ${
                  mode === 'LISTENING'
                    ? 'bg-[#FFF3D1] text-[#08090C] shadow-[0_0_32px_rgba(245,166,35,0.9)] scale-105'
                    : 'bg-gradient-to-br from-[#FFD173] via-[#F5A623] to-[#C87D10] text-[#08090C] shadow-[0_0_24px_rgba(245,166,35,0.5)] hover:shadow-[0_0_32px_rgba(245,166,35,0.75)] hover:scale-105'
                }`}
              >
                <Mic className="w-[22px] h-[22px] stroke-[2.2]" />
              </button>

              <button
                type="button"
                onClick={() => setInputOpen((prev) => !prev)}
                title="Type Command (/)"
                className={`flex items-center justify-center w-[52px] h-[52px] rounded-full backdrop-blur-xl border transition-all duration-200 cursor-pointer ${
                  inputOpen
                    ? 'bg-[#F5A623]/20 border-[#F5A623] text-[#F5A623] shadow-[0_0_20px_rgba(245,166,35,0.35)]'
                    : 'bg-[#111319]/85 border-[#F5A623]/35 text-[#F5A623]/85 hover:border-[#F5A623]/80 hover:text-[#F5A623] shadow-[0_0_16px_rgba(245,166,35,0.14)]'
                }`}
              >
                <Keyboard className="w-[20px] h-[20px] stroke-[1.9]" />
              </button>
            </div>
          </div>

          {/* Cloud Memory Archive Drawer */}
          <aside
            className={`fixed top-0 right-0 bottom-0 z-30 w-80 bg-[#0D0F14]/95 backdrop-blur-2xl border-l border-[#F5A623]/20 p-6 flex flex-col transition-transform duration-300 ease-out ${
              historyOpen ? 'translate-x-0' : 'translate-x-full'
            }`}
          >
            <div className="flex items-center justify-between pb-4 border-b border-white/[0.08]">
              <span className="text-xs font-semibold tracking-[0.24em] uppercase text-[#F5A623]">
                {cloudSynced ? 'Cloud Archive' : 'Memory Archive'}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleClearMemory}
                  title="Purge Cloud Memory"
                  className="p-1.5 rounded-full text-[#8E929F] hover:text-red-400 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setHistoryOpen(false)}
                  className="p-1.5 rounded-full text-[#8E929F] hover:text-[#F4EFE6] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {savedFacts.length > 0 && (
              <div className="py-3 border-b border-white/[0.08] space-y-1.5">
                <span className="text-[10px] font-semibold tracking-[0.2em] uppercase text-[#F5A623]/80">
                  Core Memory ({savedFacts.length})
                </span>
                <div className="max-h-28 overflow-y-auto space-y-1">
                  {savedFacts.map((fact, idx) => (
                    <div
                      key={idx}
                      className="text-[11px] text-[#F4EFE6]/90 bg-[#F5A623]/10 border border-[#F5A623]/25 px-2.5 py-1 rounded-lg"
                    >
                      - {fact}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex-1 overflow-y-auto py-4 space-y-3">
              {messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`p-3 rounded-xl text-xs leading-relaxed border ${
                    msg.sender === 'USER'
                      ? 'bg-[#F5A623]/10 border-[#F5A623]/30 text-[#F4EFE6] ml-4'
                      : 'bg-white/[0.03] border-white/[0.07] text-[#D2CEC6] mr-4'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1 text-[10px] tracking-wider uppercase text-[#F5A623]/75">
                    <span>{msg.sender}</span>
                    <span>{msg.timestamp}</span>
                  </div>
                  <p>{msg.text}</p>
                </div>
              ))}
            </div>
          </aside>
        </>
      )}
    </div>
  );
}

export default App;