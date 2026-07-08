import React, { useState, useEffect, useRef, useCallback } from 'react';

interface Message {
    id: string;
    role: 'user' | 'assistant';
    content: string;
    timestamp: Date;
    isStreaming?: boolean;
    isEmergency?: boolean;
}

const SUGGESTIONS = [
    { text: 'What to do during an earthquake?', icon: '🏚️' },
    { text: 'How to use SOS feature?', icon: '🆘' },
    { text: 'CPR first aid guide', icon: '❤️' },
    { text: 'Build emergency kit', icon: '🎒' },
    { text: 'Flood safety tips', icon: '🌊' },
    { text: 'Emergency contacts India', icon: '📞' },
];

function TypingIndicator() {
    return (
        <div style={s.typingWrap}>
            <div style={s.avatar}>🤖</div>
            <div style={s.typingBubble}>
                <span style={{ ...s.dot, animationDelay: '0ms' }} />
                <span style={{ ...s.dot, animationDelay: '160ms' }} />
                <span style={{ ...s.dot, animationDelay: '320ms' }} />
            </div>
        </div>
    );
}

function renderMarkdown(text: string): React.ReactNode {
    const lines = text.split('\n');
    const elements: React.ReactNode[] = [];
    let key = 0;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.startsWith('## ')) {
            elements.push(<div key={key++} style={s.mdH2}>{line.slice(3)}</div>);
        } else if (line.startsWith('### ')) {
            elements.push(<div key={key++} style={s.mdH3}>{line.slice(4)}</div>);
        } else if (line.startsWith('- ') || line.startsWith('* ') || /^\d+\.\s/.test(line)) {
            const txt = line.replace(/^[-*]\s|^\d+\.\s/, '');
            elements.push(
                <div key={key++} style={s.mdLi}>
                    <span style={{ color: '#FF3B3B', flexShrink: 0, marginRight: 6, lineHeight: 1.55 }}>▸</span>
                    <span style={{ flex: 1, minWidth: 0 }}>{formatInline(txt)}</span>
                </div>
            );
        } else if (line.startsWith('> ')) {
            elements.push(<div key={key++} style={s.mdBlockquote}>{line.slice(2)}</div>);
        } else if (line.trim() === '') {
            elements.push(<div key={key++} style={{ height: 6 }} />);
        } else {
            elements.push(<div key={key++} style={{ marginBottom: 2 }}>{formatInline(line)}</div>);
        }
    }
    return <>{elements}</>;
}

function formatInline(text: string): React.ReactNode {
    const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    return parts.map((p, i) => {
        if (p.startsWith('**') && p.endsWith('**')) return <strong key={i}>{p.slice(2, -2)}</strong>;
        if (p.startsWith('`') && p.endsWith('`')) return <code key={i} style={s.inlineCode}>{p.slice(1, -1)}</code>;
        return p;
    });
}

export default function AIChatbot({ token, location }: { token: string | null; location?: { lat: number; lng: number } | null }) {
    const [open, setOpen] = useState(false);
    const [messages, setMessages] = useState<Message[]>([
        {
            id: '0',
            role: 'assistant',
            content: `👋 **Hello! I'm ARIA**, SafeLink's AI Disaster Assistant.\n\nI can help with:\n- 🆘 Emergency guidance & SOS\n- 🏥 First aid (CPR, burns, bleeding)\n- 🎒 Disaster preparedness kits\n- 📱 SafeLink app features\n- 📞 Emergency contacts & helplines\n\n**How can I assist you today?**`,
            timestamp: new Date(),
        }
    ]);
    const [input, setInput] = useState('');
    const [isTyping, setIsTyping] = useState(false);
    const [isListening, setIsListening] = useState(false);
    const [minimized, setMinimized] = useState(false);
    const [hasEmergency, setHasEmergency] = useState(false);
    const bottomRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLTextAreaElement>(null);
    const recognitionRef = useRef<any>(null);

    useEffect(() => {
        bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [messages, isTyping]);

    const send = useCallback(async (text: string) => {
        if (!text.trim() || !token) return;

        const userMsg: Message = {
            id: Date.now().toString(),
            role: 'user',
            content: text.trim(),
            timestamp: new Date(),
        };

        setMessages(prev => [...prev, userMsg]);
        setInput('');
        setIsTyping(true);

        const history = messages.slice(-10).map(m => ({ role: m.role, content: m.content }));
        const aiMsgId = (Date.now() + 1).toString();

        setMessages(prev => [...prev, {
            id: aiMsgId, role: 'assistant', content: '', timestamp: new Date(), isStreaming: true
        }]);

        try {
            const BASE = (process.env as any).REACT_APP_API_URL || window.location.origin;
            const resp = await fetch(`${BASE}/api/chat`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ message: text.trim(), history, location }),
            });

            if (!resp.ok) {
                const errText = await resp.text().catch(() => resp.statusText);
                throw new Error(errText || `HTTP ${resp.status}`);
            }
            if (!resp.body) throw new Error('No response stream');

            const reader = resp.body.getReader();
            const decoder = new TextDecoder();
            let accumulated = '';
            let emergency = false;
            let buf = '';

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buf += decoder.decode(value, { stream: true });
                const lines = buf.split('\n');
                buf = lines.pop() ?? '';
                for (const line of lines) {
                    if (!line.startsWith('data: ')) continue;
                    const raw = line.slice(6).trim();
                    if (!raw) continue;
                    try {
                        const data = JSON.parse(raw);
                        if (data.type === 'chunk' && data.text) {
                            accumulated += data.text;
                            const snap = accumulated;
                            setMessages(prev => prev.map(m =>
                                m.id === aiMsgId ? { ...m, content: snap } : m
                            ));
                        } else if (data.type === 'done') {
                            emergency = !!data.isEmergency;
                        } else if (data.type === 'error') {
                            throw new Error(data.message || 'Stream error');
                        }
                    } catch (parseErr) { /* partial JSON chunk — skip */ }
                }
            }

            setMessages(prev => prev.map(m =>
                m.id === aiMsgId ? { ...m, isStreaming: false, isEmergency: emergency } : m
            ));
            if (emergency) setHasEmergency(true);
        } catch (err: any) {
            console.error('[ARIA fetch]', err?.message);
            setMessages(prev => prev.map(m =>
                m.id === aiMsgId
                    ? { ...m, content: `⚠️ Couldn't reach ARIA right now. Check your connection and try again.\n\n*Error: ${err?.message ?? 'Unknown'}*`, isStreaming: false }
                    : m
            ));
        } finally {
            setIsTyping(false);
        }
    }, [token, messages, location]);

    const handleKey = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input); }
    };

    const startVoice = () => {
        const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
        if (!SpeechRecognition) { alert('Voice input not supported in this browser.'); return; }
        const rec = new SpeechRecognition();
        rec.lang = 'en-IN';
        rec.interimResults = true;
        rec.onstart = () => setIsListening(true);
        rec.onend = () => setIsListening(false);
        rec.onresult = (e: any) => {
            const transcript = Array.from(e.results).map((r: any) => r[0].transcript).join('');
            setInput(transcript);
            if (e.results[e.results.length - 1].isFinal) send(transcript);
        };
        recognitionRef.current = rec;
        rec.start();
    };

    const stopVoice = () => { recognitionRef.current?.stop(); setIsListening(false); };

    const speakMessage = (text: string) => {
        if (!window.speechSynthesis) return;
        window.speechSynthesis.cancel();
        const clean = text.replace(/[#*`>]/g, '').replace(/\n+/g, '. ');
        const utt = new SpeechSynthesisUtterance(clean.slice(0, 500));
        utt.lang = 'en-IN';
        utt.rate = 0.95;
        window.speechSynthesis.speak(utt);
    };

    const clearChat = () => {
        setMessages([{
            id: Date.now().toString(), role: 'assistant',
            content: `👋 **Hello again!** How can I assist you today?`, timestamp: new Date()
        }]);
        setHasEmergency(false);
    };

    if (!token) return null;

    return (
        <>
            {/* Floating Button */}
            {!open && (
                <button id="aria-chatbot-btn" onClick={() => { setOpen(true); setMinimized(false); }} style={s.fab}>
                    <span style={{ fontSize: 26 }}>🤖</span>
                    {hasEmergency && <span style={s.fabPing} />}
                    <span style={s.fabLabel}>ARIA</span>
                </button>
            )}

            {/* Chat Window */}
            {open && (
                <div style={{ ...s.window, ...(minimized ? s.windowMin : {}) }} id="aria-chat-window">
                    {/* Header */}
                    <div style={s.header}>
                        <div style={s.headerLeft}>
                            <div style={s.avatarWrap}>
                                <span style={{ fontSize: 20 }}>🤖</span>
                                <span style={s.onlineDot} />
                            </div>
                            <div>
                                <div style={s.headerName}>ARIA</div>
                                <div style={s.headerSub}>SafeLink Disaster AI • Online</div>
                            </div>
                        </div>
                        <div style={{ display: 'flex', gap: 6 }}>
                            <button style={s.hBtn} onClick={clearChat} title="Clear chat">🗑️</button>
                            <button style={s.hBtn} onClick={() => setMinimized(m => !m)} title="Minimize">{minimized ? '⬆️' : '⬇️'}</button>
                            <button style={s.hBtn} onClick={() => setOpen(false)} title="Close">✕</button>
                        </div>
                    </div>

                    {!minimized && (
                        <>
                            {/* Messages */}
                            <div style={s.body}>
                                {messages.map(msg => (
                                    <div key={msg.id} style={msg.role === 'user' ? s.userRow : s.aiRow}>
                                        {msg.role === 'assistant' && (
                                            <div style={s.avatar}>🤖</div>
                                        )}
                                        <div style={{
                                            ...s.bubble,
                                            ...(msg.role === 'user' ? s.userBubble : s.aiBubble),
                                            ...(msg.isEmergency ? s.emergencyBubble : {}),
                                        }}>
                                            {msg.role === 'assistant' ? renderMarkdown(msg.content) : msg.content}
                                            {msg.isStreaming && <span style={s.cursor}>▌</span>}
                                            <div style={s.msgMeta}>
                                                <span style={s.timestamp}>
                                                    {msg.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                                </span>
                                                {msg.role === 'assistant' && msg.content && !msg.isStreaming && (
                                                    <button style={s.speakBtn} onClick={() => speakMessage(msg.content)} title="Read aloud">🔊</button>
                                                )}
                                            </div>
                                        </div>
                                        {msg.role === 'user' && <div style={s.userAvatar}>👤</div>}
                                    </div>
                                ))}
                                {isTyping && <TypingIndicator />}
                                <div ref={bottomRef} />
                            </div>

                            {/* Suggestions */}
                            {messages.length <= 1 && (
                                <div style={s.suggestions}>
                                    {SUGGESTIONS.map(sg => (
                                        <button key={sg.text} style={s.sgBtn} onClick={() => send(sg.text)}>
                                            {sg.icon} {sg.text}
                                        </button>
                                    ))}
                                </div>
                            )}

                            {/* Emergency Banner */}
                            {hasEmergency && (
                                <div style={s.emergencyBanner}>
                                    🚨 Emergency detected — <a href="tel:100" style={{ color: '#fff', fontWeight: 700 }}>Call 100</a> · <a href="tel:108" style={{ color: '#fff', fontWeight: 700 }}>108</a> · <a href="tel:101" style={{ color: '#fff', fontWeight: 700 }}>101</a>
                                </div>
                            )}

                            {/* Input */}
                            <div style={s.footer}>
                                <button
                                    style={{ ...s.iconBtn, ...(isListening ? s.listeningBtn : {}) }}
                                    onClick={isListening ? stopVoice : startVoice}
                                    title={isListening ? 'Stop recording' : 'Voice input'}
                                >
                                    {isListening ? '⏹️' : '🎤'}
                                </button>
                                <textarea
                                    ref={inputRef}
                                    style={s.input}
                                    value={input}
                                    onChange={e => setInput(e.target.value)}
                                    onKeyDown={handleKey}
                                    placeholder={isListening ? '🎤 Listening...' : 'Ask ARIA anything...'}
                                    rows={1}
                                    disabled={isTyping}
                                />
                                <button
                                    style={{ ...s.sendBtn, opacity: (!input.trim() || isTyping) ? 0.4 : 1 }}
                                    onClick={() => send(input)}
                                    disabled={!input.trim() || isTyping}
                                    title="Send"
                                >
                                    ➤
                                </button>
                            </div>
                        </>
                    )}
                </div>
            )}

            <style>{`
                @keyframes dotPulse {
                    0%,80%,100% { transform: scale(0.6); opacity: 0.4; }
                    40% { transform: scale(1); opacity: 1; }
                }
                @keyframes fabPop {
                    0% { transform: scale(0.8); opacity: 0; }
                    100% { transform: scale(1); opacity: 1; }
                }
                @keyframes windowSlide {
                    from { transform: translateY(20px) scale(0.95); opacity: 0; }
                    to { transform: translateY(0) scale(1); opacity: 1; }
                }
                @keyframes blink { 0%,100%{opacity:1} 50%{opacity:0} }
                @keyframes pingRing {
                    0% { transform: scale(1); opacity: 1; }
                    100% { transform: scale(2.5); opacity: 0; }
                }
                #aria-chatbot-btn { animation: fabPop 0.35s cubic-bezier(.34,1.56,.64,1); }
                #aria-chat-window { animation: windowSlide 0.3s cubic-bezier(.34,1.56,.64,1); }
                #aria-chatbot-btn:hover { transform: scale(1.08) translateY(-2px) !important; }
            `}</style>
        </>
    );
}

const s: Record<string, React.CSSProperties> = {
    fab: {
        position: 'fixed', bottom: 28, right: 28, zIndex: 9998,
        width: 64, height: 64, borderRadius: '50%',
        background: 'linear-gradient(135deg, #FF3B3B, #c0392b)',
        border: 'none', cursor: 'pointer', color: '#fff',
        display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
        boxShadow: '0 8px 32px rgba(255,59,59,0.5), 0 2px 8px rgba(0,0,0,0.3)',
        transition: 'transform 0.2s, box-shadow 0.2s', padding: 0, gap: 1,
    },
    fabLabel: { fontSize: 9, fontWeight: 800, letterSpacing: 1, color: '#fff' },
    fabPing: {
        position: 'absolute', top: 2, right: 2, width: 14, height: 14,
        borderRadius: '50%', background: '#F59E0B',
        animation: 'pingRing 1.5s cubic-bezier(0,0,.2,1) infinite',
    },
    window: {
        position: 'fixed', bottom: 28, right: 28, zIndex: 9999,
        width: 380, maxHeight: 620, borderRadius: 20,
        display: 'flex', flexDirection: 'column',
        background: 'rgba(15, 20, 35, 0.97)',
        backdropFilter: 'blur(20px)',
        border: '1px solid rgba(255,59,59,0.2)',
        boxShadow: '0 24px 80px rgba(0,0,0,0.6), 0 0 0 1px rgba(255,255,255,0.05)',
        overflow: 'hidden',
    },
    windowMin: { maxHeight: 64 },
    header: {
        background: 'linear-gradient(135deg, rgba(255,59,59,0.15), rgba(139,92,246,0.1))',
        borderBottom: '1px solid rgba(255,59,59,0.15)',
        padding: '14px 16px',
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        flexShrink: 0,
    },
    headerLeft: { display: 'flex', alignItems: 'center', gap: 10 },
    avatarWrap: {
        width: 40, height: 40, borderRadius: '50%',
        background: 'linear-gradient(135deg, #FF3B3B22, #8B5CF622)',
        border: '1.5px solid rgba(255,59,59,0.4)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        position: 'relative', fontSize: 20,
    },
    onlineDot: {
        position: 'absolute', bottom: 1, right: 1,
        width: 10, height: 10, borderRadius: '50%',
        background: '#10B981', border: '2px solid #0f1423',
    },
    headerName: { fontWeight: 800, fontSize: 15, color: '#fff' },
    headerSub: { fontSize: 11, color: '#10B981', fontWeight: 500 },
    hBtn: {
        background: 'transparent', border: 'none', cursor: 'pointer',
        color: '#888', fontSize: 15, padding: '4px 6px', borderRadius: 6,
        transition: 'color 0.15s',
    },
    body: {
        flex: 1, overflowY: 'auto', padding: '14px 14px 8px',
        display: 'flex', flexDirection: 'column', gap: 8,
        scrollbarWidth: 'thin',
    },
    userRow: { display: 'flex', alignItems: 'flex-end', gap: 8, justifyContent: 'flex-end' },
    aiRow: { display: 'flex', alignItems: 'flex-end', gap: 8, justifyContent: 'flex-start' },
    avatar: {
        width: 30, height: 30, borderRadius: '50%', flexShrink: 0,
        background: 'linear-gradient(135deg, #FF3B3B22, #8B5CF622)',
        border: '1px solid rgba(255,59,59,0.3)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16,
    },
    userAvatar: {
        width: 30, height: 30, borderRadius: '50%', flexShrink: 0,
        background: 'rgba(59,130,246,0.2)', border: '1px solid rgba(59,130,246,0.3)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14,
    },
    bubble: {
        maxWidth: '88%', padding: '10px 14px', borderRadius: 16,
        fontSize: 13, lineHeight: 1.6, wordBreak: 'break-word',
        overflowWrap: 'break-word',
    },
    aiBubble: {
        background: 'rgba(255,255,255,0.06)',
        border: '1px solid rgba(255,255,255,0.08)',
        borderBottomLeftRadius: 4, color: '#e8ecf3',
    },
    userBubble: {
        background: 'linear-gradient(135deg, #FF3B3B, #c0392b)',
        borderBottomRightRadius: 4, color: '#fff',
    },
    emergencyBubble: {
        border: '1.5px solid rgba(255,59,59,0.5)',
        background: 'rgba(255,59,59,0.08)',
    },
    cursor: { animation: 'blink 0.7s infinite', marginLeft: 2, color: '#FF3B3B' },
    msgMeta: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6, marginTop: 4 },
    timestamp: { fontSize: 10, color: 'rgba(255,255,255,0.3)', whiteSpace: 'nowrap' as any },
    speakBtn: {
        background: 'none', border: 'none', cursor: 'pointer',
        fontSize: 12, padding: 0, opacity: 0.5, color: '#fff',
    },
    typingWrap: { display: 'flex', alignItems: 'flex-end', gap: 8 },
    typingBubble: {
        background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.08)',
        borderRadius: '16px 16px 16px 4px', padding: '10px 16px',
        display: 'flex', gap: 4, alignItems: 'center',
    },
    dot: {
        width: 7, height: 7, borderRadius: '50%', background: '#FF3B3B',
        display: 'inline-block', animation: 'dotPulse 1.2s ease-in-out infinite',
    },
    suggestions: {
        padding: '8px 12px', display: 'flex', flexWrap: 'wrap', gap: 6, borderTop: '1px solid rgba(255,255,255,0.06)',
    },
    sgBtn: {
        background: 'rgba(255,59,59,0.08)', border: '1px solid rgba(255,59,59,0.2)',
        borderRadius: 20, padding: '5px 10px', cursor: 'pointer', color: '#ccc',
        fontSize: 11, whiteSpace: 'nowrap' as any, transition: 'all 0.15s',
    },
    emergencyBanner: {
        background: '#FF3B3B', color: '#fff', fontSize: 12, fontWeight: 600,
        padding: '8px 14px', textAlign: 'center' as any,
    },
    footer: {
        borderTop: '1px solid rgba(255,255,255,0.07)',
        padding: '10px 12px', display: 'flex', gap: 8, alignItems: 'flex-end', flexShrink: 0,
    },
    iconBtn: {
        background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.1)',
        borderRadius: 10, width: 36, height: 36, cursor: 'pointer',
        display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16, flexShrink: 0,
        color: '#888', transition: 'all 0.15s',
    },
    listeningBtn: { background: 'rgba(255,59,59,0.2)', border: '1px solid rgba(255,59,59,0.5)', color: '#FF3B3B' },
    input: {
        flex: 1, background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.1)',
        borderRadius: 12, color: '#fff', fontSize: 13, padding: '9px 12px',
        resize: 'none', outline: 'none', fontFamily: 'Inter, sans-serif',
        maxHeight: 100, overflowY: 'auto',
    },
    sendBtn: {
        width: 36, height: 36, borderRadius: 10, border: 'none',
        background: 'linear-gradient(135deg, #FF3B3B, #c0392b)',
        color: '#fff', fontSize: 17, cursor: 'pointer', flexShrink: 0,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        transition: 'opacity 0.15s', boxShadow: '0 4px 12px rgba(255,59,59,0.4)',
    },
    // Markdown
    mdH2: { fontWeight: 800, fontSize: 14, color: '#FF3B3B', marginBottom: 6, marginTop: 4 },
    mdH3: { fontWeight: 700, fontSize: 13, color: '#F59E0B', marginBottom: 4, marginTop: 4 },
    mdLi: { display: 'flex', alignItems: 'flex-start', marginBottom: 4, lineHeight: 1.6, width: '100%' },
    mdBlockquote: {
        borderLeft: '3px solid #FF3B3B', paddingLeft: 10,
        color: '#aaa', fontStyle: 'italic', marginBottom: 4,
    },
    inlineCode: {
        background: 'rgba(255,59,59,0.15)', borderRadius: 4,
        padding: '1px 5px', fontSize: 12, fontFamily: 'monospace', color: '#FF6B6B',
    },
};
