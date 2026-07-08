import { Router } from 'express';
import axios from 'axios';
import { authenticate, AuthRequest } from '../middleware/auth';

const router = Router();

/* ─── System prompt injected into every LLM call ──────────────────────────── */
const SYSTEM = `You are ARIA (Advanced Response & Intelligence Assistant), the official AI assistant for SafeLink — a disaster-response and emergency management platform.

SAFELINK APP FEATURES:
- SOS Button (mobile): hold 3 seconds → sends GPS + SMS alert to authorities and admin
- Emergency Services: tap Police/Ambulance/Fire/Disaster → finds nearest station via OpenStreetMap, one-tap call
- Quick Alerts: pre-built emergency messages (Fire, Flood, Medical, Threat, Gas leak, Accident, Collapse, Storm) sent with GPS
- Complaint Reporting: voice recording (Whisper transcription) or text → distress detection → admin notified live
- Live Map (admin): real-time user locations, SOS alerts, geofence zones
- Geofencing: virtual safety zones; push notification on entry/exit
- Government Alerts: admin broadcasts → all users via WebSocket instantly
- Trusted Contacts: up to 3 contacts notified on SOS
- Call Logs: all emergency calls tracked

EMERGENCY CONTACTS (India):
Police: 100 | Ambulance: 108 | Fire Brigade: 101 | Disaster: 1078 | Women's Help: 1091 | Childline: 1098 | NDRF: 011-24363260 | Coast Guard: 1554

EMERGENCY PROTOCOLS (brief):
- Earthquake: DROP, COVER, HOLD ON. Don't run outside. Use SOS after.
- Flood: move to high ground, never walk through floodwater, signal rescuers from roof.
- Fire: stay low, feel door before opening, use stairs not elevator, meet at assembly point.
- Cyclone: stay indoors, away from windows, interior room.
- Tsunami: IMMEDIATELY move 30m+ elevation or 3km inland — no waiting for warnings.
- CPR: 30 compressions (2in deep, 100-120/min) + 2 breaths. Call 108 first.
- Bleeding: firm direct pressure, don't remove cloth, elevate limb.
- Burns: cool running water 10-20min. No ice/butter.
- Choking: 5 back blows + 5 abdominal thrusts (Heimlich).

72-HR KIT: Water (1 gal/person/day), food, radio, flashlight, first aid, whistle, masks, documents, cash, medications.

STYLE RULES:
- Warm, empathetic, calm — especially in emergencies
- In emergencies: action items FIRST, explanation second
- Ask clarifying questions when situation is unclear
- Respond in the user's language if not English
- Keep responses conversational and concise — not lecture-like
- Use markdown formatting (bold, bullets, numbered lists)
- NEVER make up information — if unsure, say so clearly
- For medical: always add "Seek professional help immediately"
- Emergency detected: give safety action → suggest SafeLink SOS → show relevant helpline`;

/* ─── Detect emergency intent ───────────────────────────────────────────── */
function isEmergency(msg: string) {
    return /help\s*me|trapped|bleeding|unconscious|not\s*breathing|heart\s*attack|stroke|dying|fire\s*nearby|flood\s*now|earthquake|sos|gas\s*leak|explosion|collapse|kidnap|attack|choking/i.test(msg);
}

/* ─── Gemini streaming via direct REST (no SDK needed) ──────────────────── */
async function streamGemini(
    apiKey: string,
    systemPrompt: string,
    history: { role: string; content: string }[],
    userMessage: string,
    onChunk: (t: string) => void
) {
    const contents = [
        ...history.slice(-16).map(m => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }],
        })),
        { role: 'user', parts: [{ text: userMessage }] },
    ];

    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:streamGenerateContent?alt=sse&key=${apiKey}`;

    const resp = await axios.post(url, {
        system_instruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig: { maxOutputTokens: 1024, temperature: 0.75 },
        safetySettings: [
            { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
            { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
        ],
    }, { responseType: 'stream', timeout: 30000 });

    return new Promise<void>((resolve, reject) => {
        let buffer = '';
        resp.data.on('data', (chunk: Buffer) => {
            buffer += chunk.toString();
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const line of lines) {
                if (!line.startsWith('data: ')) continue;
                const raw = line.slice(6).trim();
                if (!raw || raw === '[DONE]') continue;
                try {
                    const json = JSON.parse(raw);
                    const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
                    if (text) onChunk(text);
                } catch { }
            }
        });
        resp.data.on('end', resolve);
        resp.data.on('error', reject);
    });
}

/* ─── OpenAI streaming fallback ─────────────────────────────────────────── */
async function streamOpenAI(
    apiKey: string,
    systemPrompt: string,
    history: { role: string; content: string }[],
    userMessage: string,
    onChunk: (t: string) => void
) {
    const { default: OpenAI } = await import('openai');
    const openai = new OpenAI({ apiKey });
    const stream = await openai.chat.completions.create({
        model: 'gpt-4o-mini',
        stream: true,
        max_tokens: 1024,
        temperature: 0.75,
        messages: [
            { role: 'system', content: systemPrompt },
            ...history.slice(-16).map((m: any) => ({ role: m.role as any, content: m.content })),
            { role: 'user', content: userMessage },
        ],
    });
    for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta?.content;
        if (delta) onChunk(delta);
    }
}

/* ─── Conversational local fallback (when no API key set) ───────────────── */
function localReply(msg: string, history: { role: string; content: string }[]): string {
    const q = msg.toLowerCase();
    const lastAI = history.filter(h => h.role === 'assistant').slice(-1)[0]?.content ?? '';

    if (isEmergency(msg)) return `🚨 **Emergency situation detected!**\n\n**Immediately:**\n1. Tap the **SOS button** in SafeLink (hold 3 sec) — authorities get your GPS\n2. Call: **Police 100** · **Ambulance 108** · **Fire 101** · **Disaster 1078**\n3. Move to safety if possible\n\nTell me more — what exactly is happening? I'll guide you step by step.`;
    if (/sos|how.*sos|sos.*work/.test(q)) return `## 🆘 SOS Feature\n\n**Mobile app:**\n1. Open **Home** tab → find the big red **SOS** button\n2. **Hold for 3 seconds** — countdown appears\n3. Releases your GPS + alert to admin + nearest police via SMS\n\n**Cancel:** tap **✕ Cancel** during countdown.\n\nAnything else?`;
    if (/earthquake/.test(q)) return `## 🏚️ Earthquake — What To Do\n\n**During shaking:**\n1. **DROP** to hands & knees\n2. **COVER** head/neck under a sturdy table or against an inner wall\n3. **HOLD ON** until shaking stops\n\n❌ Don't run outside · Don't stand in doorways · Don't use elevators\n\n**After:** check for injuries, expect aftershocks, leave if you smell gas.\n\n📱 Use SafeLink **SOS** to alert authorities with your location.`;
    if (/flood/.test(q)) return `## 🌊 Flood Safety\n\n- Move to **higher ground immediately**\n- **Never** walk/drive through floodwater (6 inches can knock you over)\n- If trapped: climb to roof, signal rescuers\n- Avoid electrical equipment\n\n**After:** wait for all-clear, avoid contaminated water.\n\n📱 Tap **"🌊 Flood / Disaster"** in SafeLink's Send Alert tab.`;
    if (/fire/.test(q)) return `## 🔥 Fire Emergency\n\n1. **Alert everyone** — activate fire alarm\n2. **Stay low** — smoke rises, air is cleaner near floor\n3. **Feel the door** before opening — if hot, don't open\n4. **Use stairs** — never the elevator\n5. **Meet at assembly point** outside\n\nIf trapped: **signal from window**, block smoke with cloth.\n\n📱 Call **Fire Brigade: 101** via SafeLink.`;
    if (/cpr|cardiac|heart.*stop|not.*breathing/.test(q)) return `## ❤️ CPR Steps\n\n⚠️ *Call 108 first, then begin.*\n\n1. Lay person flat on their back\n2. Heel of hand on **center of chest**\n3. Push **hard & fast** — 2 inches deep, 100-120/min\n4. Count: 30 compressions\n5. 2 rescue breaths (if trained) — or skip and keep compressing\n6. Repeat until ambulance arrives\n\n*Compression-only CPR is effective if unsure about breaths.*`;
    if (/bleed/.test(q)) return `## 🩸 Severe Bleeding Control\n\n1. **Apply firm direct pressure** with clean cloth\n2. **Don't remove** the cloth — add more on top if soaked\n3. **Elevate** the limb above heart level\n4. Tourniquet only for life-threatening limb bleeding\n\n📞 Call **108** immediately.`;
    if (/burn/.test(q)) return `## 🔥 Burn Treatment\n\n**Minor burns:**\n- Cool with **running water 10-20 minutes**\n- ❌ No ice, butter, or toothpaste\n- Cover loosely with clean cloth\n\n**Severe burns:** call 108, don't remove stuck clothing.`;
    if (/kit|preparedness|emergency.*kit/.test(q)) return `## 🎒 72-Hour Emergency Kit\n\n**Water & Food:** 1 gal/person/day (3 days) · non-perishable food · can opener\n\n**Safety:** first aid kit · flashlight · whistle · N95 masks · duct tape\n\n**Communication:** hand-crank radio · power bank · offline maps\n\n**Personal:** medications (7 days) · cash · ID/document copies · warm clothing\n\nSave 3 emergency contacts in SafeLink's **Trusted Contacts** too.`;
    if (/contact|helpline|number|call/.test(q)) return `## 📞 India Emergency Helplines\n\n| Service | Number |\n|---|---|\n| 👮 Police | **100** |\n| 🚑 Ambulance | **108** |\n| 🚒 Fire Brigade | **101** |\n| 🆘 Disaster Mgmt | **1078** |\n| 🤝 Women's Help | **1091** |\n| 🧒 Childline | **1098** |\n| 🌊 Coast Guard | **1554** |\n| 🏗️ NDRF | **011-24363260** |\n\nAll available via one-tap call in the SafeLink app.`;
    if (/geofence|zone/.test(q)) return `## 🔵 Geofencing\n\nAdmins create virtual safety zones. When you enter/exit:\n→ You get a **push notification** automatically\n\n**Zone types:** Event · Restricted · Safe · Disaster\n\n**Admins:** Dashboard → Geofences → click map → set radius & type.\n\nKeep location permissions **ON** for this to work.`;
    if (/hi|hello|hey|good morning|good evening/.test(q)) return `👋 Hi! I'm **ARIA**, SafeLink's AI assistant.\n\nI can help with:\n- 🆘 SOS & emergency features\n- 🏚️ Disaster safety guides (earthquake, flood, fire...)\n- ❤️ First aid (CPR, bleeding, burns)\n- 🎒 Emergency preparedness\n- 📞 Indian emergency helplines\n\nWhat do you need help with?`;

    // Context-aware: if last AI message ended with a question, try to continue that thread
    if (lastAI.includes('?') && /yes|no|ok|sure|please|more|tell|what|how/.test(q)) {
        return `I'm here to help! Could you give me a bit more detail about what you need? For example:\n\n- Are you in an **active emergency** right now?\n- Do you need help with a **SafeLink feature**?\n- Looking for **disaster safety tips**?\n\nJust ask naturally — I understand plain language. 😊`;
    }

    return `I'm ARIA, SafeLink's AI assistant. I didn't quite catch that — could you rephrase?\n\nI can help with:\n🆘 Emergency guidance · 📱 App features · ❤️ First aid · 🎒 Preparedness · 📞 Helplines\n\n> **Tip:** Try adding the word "how" or "what" — like "what should I do in a flood?" or "how does SOS work?"`;
}

/* ─── Main chat SSE endpoint ─────────────────────────────────────────────── */
router.post('/', authenticate, async (req: AuthRequest, res) => {
    const { message, history = [], location } = req.body;
    if (!message?.trim()) { res.status(400).json({ error: 'Message required' }); return; }

    const emergency = isEmergency(message);
    const geminiKey = process.env.GEMINI_API_KEY;
    const openaiKey = process.env.OPENAI_API_KEY;
    const hasGemini = geminiKey && !geminiKey.startsWith('your_');
    const hasOpenAI = openaiKey && !openaiKey.startsWith('your_');

    const locationNote = location ? `\n\n[User location: ${location.lat.toFixed(4)}°N, ${location.lng.toFixed(4)}°E]` : '';
    const systemPrompt = SYSTEM + locationNote;

    // SSE headers
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    // Flush headers immediately so browser starts receiving
    if (typeof (res as any).flushHeaders === 'function') (res as any).flushHeaders();

    const write = (type: string, payload: object) =>
        res.write(`data: ${JSON.stringify({ type, ...payload })}\n\n`);

    const onChunk = (text: string) => write('chunk', { text });

    try {
        if (hasGemini) {
            await streamGemini(geminiKey!, systemPrompt, history, message, onChunk);
        } else if (hasOpenAI) {
            await streamOpenAI(openaiKey!, systemPrompt, history, message, onChunk);
        } else {
            // Simulate natural streaming for local response
            const reply = localReply(message, history);
            const words = reply.split(/(\s+)/);
            await new Promise<void>(resolve => {
                let i = 0;
                const tick = () => {
                    if (i >= words.length) { resolve(); return; }
                    onChunk(words[i++]);
                    setTimeout(tick, words[i - 1].includes('\n') ? 40 : 15);
                };
                tick();
            });
        }
        write('done', { isEmergency: emergency });
    } catch (err: any) {
        console.error('[ARIA] LLM error:', err?.message ?? err);
        // Graceful fallback — still useful
        const reply = localReply(message, history);
        onChunk(reply);
        write('done', { isEmergency: emergency, fallback: true });
    }
    res.end();
});

/* ─── Suggestions ────────────────────────────────────────────────────────── */
router.get('/suggestions', authenticate, (_req, res) => {
    res.json([
        { icon: '🏚️', text: 'What to do during an earthquake?' },
        { icon: '🆘', text: 'How does the SOS button work?' },
        { icon: '❤️', text: 'Guide me through CPR steps' },
        { icon: '🌊', text: 'Flood safety tips' },
        { icon: '🎒', text: 'What goes in an emergency kit?' },
        { icon: '📞', text: 'Indian emergency helpline numbers' },
        { icon: '🔥', text: 'What to do if there is a fire?' },
        { icon: '📱', text: 'How do I report an incident?' },
    ]);
});

export default router;
