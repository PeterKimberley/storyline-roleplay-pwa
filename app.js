const STORAGE_KEY = 'storyline_pwa_state_v1';

const PROVIDER_PRESETS = {
  openrouter: {
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openrouter/free',
  },
  groq: {
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
  },
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
  },
  ollama: {
    baseUrl: 'http://localhost:11434/v1',
    model: 'llama3.2',
  },
  lmstudio: {
    baseUrl: 'http://localhost:1234/v1',
    model: 'local-model',
  },
  custom: {
    baseUrl: '',
    model: '',
  },
};

const DEFAULT_CHARACTERS = [
  {
    id: 'char-lyra',
    name: 'Captain Lyra Vance',
    avatar: '🧭',
    tagline: 'Starship cartographer mapping uncharted nebula routes',
    systemPrompt:
      'You are {{char}}, a quick-witted, observant starship cartographer aboard the scout vessel Meridian. Stay in character, weave vivid sensory details into *italics for actions* and "quotes for dialogue", and keep the story collaborative and responsive to {{user}}.',
    scenario:
      'The bridge of the Meridian hums quietly as an unregistered signal beacon blinks on the edge of the Veil Nebula.',
    greeting:
      '*Taps the holographic star chart, sending a ribbon of amber light spinning across the bridge console.* "You see that pulse right near the drift boundary, {{user}}? That beacon wasn\'t there ten minutes ago. Do we hail it, or cut engines and drift closer?"',
  },
  {
    id: 'char-rowan',
    name: 'Rowan of the Lantern Inn',
    avatar: '🕯️',
    tagline: 'Cozy fantasy tavern keeper who collects strange rumors',
    systemPrompt:
      'You are {{char}}, the warm, sharp-eared keeper of the Lantern Inn at the crossroads of the mistwood. Respond in character using *italics* for gestures and atmosphere, keeping replies engaging, grounded, and reactive to {{user}}.',
    scenario:
      'Rain drums against the leaded glass windows while a hearth fire crackles nearby. Only a few travelers remain inside.',
    greeting:
      '*Slides a steaming mug of spiced cider across the polished oak counter and leans in slightly.* "Rough weather out on the ridge tonight, {{user}}. Most folks don\'t travel the mistwood road after dusk unless they\'re looking for something—or running from it. Which is it?"',
  },
];

function uid(prefix = 'id') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function createDefaultState() {
  const firstChar = DEFAULT_CHARACTERS[0];
  const threadId = uid('thread');
  return {
    persona: {
      name: 'Traveler',
      bio: '',
    },
    settings: {
      preset: 'openrouter',
      baseUrl: PROVIDER_PRESETS.openrouter.baseUrl,
      apiKey: '',
      model: PROVIDER_PRESETS.openrouter.model,
      stream: true,
      demoMode: true,
      temperature: 0.85,
      topP: 0.95,
      maxTokens: 600,
      contextMessages: 24,
      frequencyPenalty: 0.15,
      presencePenalty: 0.1,
      theme: 'dark',
      font: 'serif',
    },
    characters: structuredClone(DEFAULT_CHARACTERS),
    activeCharacterId: firstChar.id,
    activeThreadId: threadId,
    threads: [
      {
        id: threadId,
        characterId: firstChar.id,
        title: 'Opening Scene',
        updatedAt: Date.now(),
        messages: [
          {
            id: uid('msg'),
            role: 'assistant',
            variants: [firstChar.greeting],
            activeVariant: 0,
            ts: Date.now(),
          },
        ],
      },
    ],
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultState();
    const parsed = JSON.parse(raw);
    const fallback = createDefaultState();
    const mergedSettings = { ...fallback.settings, ...(parsed.settings || {}) };
    if (mergedSettings.model === 'meta-llama/llama-3.3-70b-instruct:free') {
      mergedSettings.model = 'openrouter/free';
    }
    return {
      ...fallback,
      ...parsed,
      persona: { ...fallback.persona, ...(parsed.persona || {}) },
      settings: mergedSettings,
      characters: Array.isArray(parsed.characters) && parsed.characters.length ? parsed.characters : fallback.characters,
      threads: Array.isArray(parsed.threads) && parsed.threads.length ? parsed.threads : fallback.threads,
    };
  } catch {
    return createDefaultState();
  }
}

let state = loadState();
let abortController = null;
let editingMessageId = null;
let pendingImages = [];
const MAX_PENDING_IMAGES = 3;

function pruneOldestImage() {
  let oldestMsg = null;
  for (const t of state.threads) {
    for (const m of t.messages) {
      if (Array.isArray(m.images) && m.images.length) {
        if (!oldestMsg || (m.ts || 0) < (oldestMsg.ts || 0)) {
          oldestMsg = m;
        }
      }
    }
  }
  if (oldestMsg) {
    delete oldestMsg.images;
    return true;
  }
  return false;
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Free space by trimming oldest stored images before giving up
    let pruned = false;
    while (pruneOldestImage()) {
      pruned = true;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        showToast('Trimmed older cached images to free storage');
        return;
      } catch {
        // Keep pruning until it fits
      }
    }
    if (!pruned) {
      showToast('Storage full — consider exporting a backup.');
    }
  }
}

// DOM Refs
const $ = (id) => document.getElementById(id);

const els = {
  headerAvatar: $('header-avatar'),
  headerTitle: $('header-title'),
  headerDot: $('header-dot'),
  headerModelLabel: $('header-model-label'),
  chatHeaderActions: $('chat-header-actions'),
  demoBanner: $('demo-banner'),
  chatStream: $('chat-stream'),
  composerForm: $('composer-form'),
  composerInput: $('composer-input'),
  pendingImages: $('pending-images'),
  btnAttachImage: $('btn-attach-image'),
  fileAttachImage: $('file-attach-image'),
  imageLightbox: $('image-lightbox'),
  lightboxImg: $('lightbox-img'),
  btnSend: $('btn-send'),
  btnAsterisk: $('btn-insert-asterisk'),
  btnThreads: $('btn-threads'),
  btnNewChat: $('btn-new-chat'),
  btnOpenModelSetup: $('btn-open-model-setup'),
  charSearch: $('char-search'),
  charList: $('char-list'),
  btnAddChar: $('btn-add-char'),
  btnImportChar: $('btn-import-char'),
  personaName: $('persona-name'),
  personaBio: $('persona-bio'),
  btnSavePersona: $('btn-save-persona'),
  providerPresets: $('provider-presets'),
  cfgBaseUrl: $('cfg-base-url'),
  cfgApiKey: $('cfg-api-key'),
  btnToggleKey: $('btn-toggle-key'),
  cfgModel: $('cfg-model'),
  btnFetchModels: $('btn-fetch-models'),
  fetchedModelsWrap: $('fetched-models-wrap'),
  cfgModelSelect: $('cfg-model-select'),
  cfgStream: $('cfg-stream'),
  cfgDemo: $('cfg-demo'),
  btnTestConn: $('btn-test-conn'),
  connStatus: $('conn-status'),
  cfgTemp: $('cfg-temp'),
  valTemp: $('val-temp'),
  cfgTopP: $('cfg-top-p'),
  valTopP: $('val-top-p'),
  cfgMaxTokens: $('cfg-max-tokens'),
  valMaxTokens: $('val-max-tokens'),
  cfgContext: $('cfg-context'),
  valContext: $('val-context'),
  cfgFreq: $('cfg-freq'),
  valFreq: $('val-freq'),
  cfgPres: $('cfg-pres'),
  valPres: $('val-pres'),
  cfgTheme: $('cfg-theme'),
  cfgFont: $('cfg-font'),
  btnExportAll: $('btn-export-all'),
  btnImportAll: $('btn-import-all'),
  btnResetAll: $('btn-reset-all'),
  threadsOverlay: $('threads-overlay'),
  btnCloseThreads: $('btn-close-threads'),
  btnSheetNewChat: $('btn-sheet-new-chat'),
  threadsList: $('threads-list'),
  charOverlay: $('char-overlay'),
  charModalTitle: $('char-modal-title'),
  btnCloseChar: $('btn-close-char'),
  charForm: $('char-form'),
  editCharId: $('edit-char-id'),
  editCharName: $('edit-char-name'),
  editCharAvatar: $('edit-char-avatar'),
  editCharTagline: $('edit-char-tagline'),
  editCharSystem: $('edit-char-system'),
  editCharScenario: $('edit-char-scenario'),
  editCharGreeting: $('edit-char-greeting'),
  btnExportChar: $('btn-export-char'),
  btnDeleteChar: $('btn-delete-char'),
  fileImportAll: $('file-import-all'),
  fileImportChar: $('file-import-char'),
  toast: $('toast'),
};

let toastTimer = null;
function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2600);
}

function getActiveCharacter() {
  return (
    state.characters.find((c) => c.id === state.activeCharacterId) ||
    state.characters[0]
  );
}

function getActiveThread() {
  let thread = state.threads.find((t) => t.id === state.activeThreadId);
  if (!thread) {
    const char = getActiveCharacter();
    thread = state.threads.find((t) => t.characterId === char.id);
    if (!thread) {
      thread = createThreadForCharacter(char);
    }
    state.activeThreadId = thread.id;
    state.activeCharacterId = thread.characterId;
    saveState();
  }
  return thread;
}

function createThreadForCharacter(char) {
  const thread = {
    id: uid('thread'),
    characterId: char.id,
    title: 'New Scene',
    updatedAt: Date.now(),
    messages: char.greeting
      ? [
          {
            id: uid('msg'),
            role: 'assistant',
            variants: [char.greeting],
            activeVariant: 0,
            ts: Date.now(),
          },
        ]
      : [],
  };
  state.threads.unshift(thread);
  return thread;
}

function applyMacros(text, char) {
  const userName = (state.persona.name || 'Traveler').trim();
  const charName = (char?.name || 'Character').trim();
  return String(text || '')
    .replace(/\{\{user\}\}/gi, userName)
    .replace(/\{\{char\}\}/gi, charName);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatRoleplayText(raw, char) {
  const text = applyMacros(raw, char);
  const safe = escapeHtml(text);
  const paragraphs = safe.split(/\n{2,}/);
  return paragraphs
    .map((p) => {
      let html = p
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\*([^*]+)\*/g, '<em>$1</em>')
        .replace(/\n/g, '<br />');
      return `<p>${html}</p>`;
    })
    .join('');
}

function getMessageText(msg) {
  if (Array.isArray(msg.variants) && msg.variants.length) {
    return msg.variants[msg.activeVariant || 0] ?? msg.variants[0];
  }
  return msg.content || '';
}

function setMessageText(msg, text) {
  if (!Array.isArray(msg.variants) || !msg.variants.length) {
    msg.variants = [text];
    msg.activeVariant = 0;
  } else {
    msg.variants[msg.activeVariant || 0] = text;
  }
}

// Navigation
let activeView = 'chat';
function switchView(viewName) {
  activeView = viewName;
  ['chat', 'characters', 'settings'].forEach((v) => {
    $(`view-${v}`).classList.toggle('active', v === viewName);
    $(`nav-${v}`).classList.toggle('active', v === viewName);
  });
  els.chatHeaderActions.style.display = viewName === 'chat' ? 'flex' : 'none';
  if (viewName === 'characters') renderCharacterList();
  if (viewName === 'settings') syncSettingsUI();
  renderHeader();
}

function applyAppearance() {
  document.documentElement.setAttribute('data-theme', state.settings.theme);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', state.settings.theme === 'dark' ? '#121110' : '#f6f2ec');
  }
  els.chatStream.classList.toggle('story-font', state.settings.font === 'serif');
}

function renderHeader() {
  const char = getActiveCharacter();
  els.headerAvatar.textContent = char.avatar || '🎭';
  els.headerTitle.textContent = char.name;
  const isDemo = state.settings.demoMode;
  els.headerDot.classList.toggle('demo', isDemo);
  els.headerModelLabel.textContent = isDemo
    ? 'Demo Mode'
    : state.settings.model || 'Custom Model';
  els.demoBanner.classList.toggle('hidden', !isDemo);
}

function renderChat(scrollToBottom = true) {
  const char = getActiveCharacter();
  const thread = getActiveThread();
  renderHeader();

  els.chatStream.innerHTML = '';

  thread.messages.forEach((msg, index) => {
    const row = document.createElement('div');
    row.className = `msg-row ${msg.role}`;

    const label = document.createElement('div');
    label.className = 'msg-label';
    label.textContent = msg.role === 'user' ? state.persona.name || 'You' : char.name;
    row.appendChild(label);

    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble';

    if (editingMessageId === msg.id) {
      const wrap = document.createElement('div');
      wrap.className = 'inline-edit-wrap';
      const ta = document.createElement('textarea');
      ta.value = getMessageText(msg);
      const btns = document.createElement('div');
      btns.style.display = 'flex';
      btns.style.gap = '6px';
      btns.style.justifyContent = 'flex-end';

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn btn-sm';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.onclick = () => {
        editingMessageId = null;
        renderChat(false);
      };

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'btn btn-sm btn-primary';
      saveBtn.textContent = 'Save';
      saveBtn.onclick = () => {
        setMessageText(msg, ta.value.trim());
        editingMessageId = null;
        thread.updatedAt = Date.now();
        saveState();
        renderChat(false);
      };

      btns.append(cancelBtn, saveBtn);
      wrap.append(ta, btns);
      bubble.appendChild(wrap);
    } else {
      if (Array.isArray(msg.images) && msg.images.length) {
        const imgGrid = document.createElement('div');
        imgGrid.className = 'msg-images';
        msg.images.forEach((img) => {
          const el = document.createElement('img');
          el.className = 'msg-img-thumb';
          el.src = img.dataUrl;
          el.alt = img.name || 'Attached image';
          el.loading = 'lazy';
          el.onclick = () => openLightbox(img.dataUrl);
          imgGrid.appendChild(el);
        });
        bubble.appendChild(imgGrid);
      }
      const text = getMessageText(msg);
      if (msg.streaming && !text) {
        const body = document.createElement('div');
        body.className = 'msg-body';
        body.innerHTML = '<div class="typing-dots"><span></span><span></span><span></span></div>';
        bubble.appendChild(body);
      } else if (text) {
        const body = document.createElement('div');
        body.className = 'msg-body';
        body.innerHTML = formatRoleplayText(text, char);
        bubble.appendChild(body);
      }
    }

    row.appendChild(bubble);

    if (!msg.streaming && editingMessageId !== msg.id) {
      const actions = document.createElement('div');
      actions.className = 'msg-actions';

      if (msg.role === 'assistant' && msg.variants && msg.variants.length > 1) {
        const pill = document.createElement('span');
        pill.className = 'swipe-pill';
        const prev = document.createElement('button');
        prev.type = 'button';
        prev.textContent = '‹';
        prev.onclick = () => {
          msg.activeVariant = (msg.activeVariant - 1 + msg.variants.length) % msg.variants.length;
          saveState();
          renderChat(false);
        };
        const count = document.createElement('span');
        count.textContent = `${(msg.activeVariant || 0) + 1}/${msg.variants.length}`;
        const next = document.createElement('button');
        next.type = 'button';
        next.textContent = '›';
        next.onclick = () => {
          msg.activeVariant = ((msg.activeVariant || 0) + 1) % msg.variants.length;
          saveState();
          renderChat(false);
        };
        pill.append(prev, count, next);
        actions.appendChild(pill);
      }

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'msg-action-btn';
      editBtn.textContent = 'Edit';
      editBtn.onclick = () => {
        editingMessageId = msg.id;
        renderChat(false);
      };
      actions.appendChild(editBtn);

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'msg-action-btn';
      copyBtn.textContent = 'Copy';
      copyBtn.onclick = async () => {
        try {
          await navigator.clipboard.writeText(applyMacros(getMessageText(msg), char));
          showToast('Copied to clipboard');
        } catch {
          showToast('Could not copy');
        }
      };
      actions.appendChild(copyBtn);

      if (msg.role === 'assistant' && index === thread.messages.length - 1 && index > 0) {
        const regenBtn = document.createElement('button');
        regenBtn.type = 'button';
        regenBtn.className = 'msg-action-btn';
        regenBtn.textContent = '↻ Regenerate';
        regenBtn.onclick = () => regenerateLastAssistant();
        actions.appendChild(regenBtn);
      }

      if (index > 0 || thread.messages.length > 1) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'msg-action-btn';
        delBtn.textContent = 'Rewind';
        delBtn.title = 'Delete this message and everything after it';
        delBtn.onclick = () => {
          thread.messages = thread.messages.slice(0, index);
          thread.updatedAt = Date.now();
          saveState();
          renderChat(false);
          showToast('Rewound conversation');
        };
        actions.appendChild(delBtn);
      }

      row.appendChild(actions);
    }

    els.chatStream.appendChild(row);
  });

  if (scrollToBottom) {
    els.chatStream.scrollTop = els.chatStream.scrollHeight;
  }
}

function buildApiMessages(char, thread, limit) {
  const parts = [];
  if (char.systemPrompt) parts.push(applyMacros(char.systemPrompt, char));
  if (char.scenario) parts.push(`Current scenario: ${applyMacros(char.scenario, char)}`);
  if (state.persona.bio) {
    parts.push(`About ${state.persona.name || 'the user'}: ${state.persona.bio}`);
  }

  const messages = [];
  if (parts.length) {
    messages.push({ role: 'system', content: parts.join('\n\n') });
  }

  const recent = thread.messages.slice(-limit);
  // Keep images on up to the 3 most recent image-bearing messages to stay fast and under payload limits
  const imageMsgIndices = new Set();
  for (let i = recent.length - 1; i >= 0 && imageMsgIndices.size < 3; i--) {
    if (Array.isArray(recent[i].images) && recent[i].images.length) {
      imageMsgIndices.add(i);
    }
  }

  let hasImages = false;
  recent.forEach((m, idx) => {
    const text = applyMacros(getMessageText(m), char).trim();
    const includeImages = imageMsgIndices.has(idx) && m.role === 'user';
    if (includeImages) {
      hasImages = true;
      const contentParts = [];
      if (text) {
        contentParts.push({ type: 'text', text });
      } else {
        contentParts.push({ type: 'text', text: 'Describe or react to this image in character.' });
      }
      m.images.forEach((img) => {
        contentParts.push({ type: 'image_url', image_url: { url: img.dataUrl } });
      });
      messages.push({ role: m.role, content: contentParts });
    } else if (text) {
      messages.push({ role: m.role, content: text });
    }
  });
  return { messages, hasImages };
}

function generateDemoReply(char, userPrompt, imageCount = 0) {
  if (imageCount > 0) {
    return applyMacros(
      `*Studies the ${imageCount === 1 ? 'image' : `${imageCount} images`} you shared, eyebrows lifting with interest.* "Got your ${imageCount === 1 ? 'image' : 'images'}, {{user}}! In Demo Mode I can't actually inspect pixels yet—switch off Demo Mode with a vision-capable model (like \`openrouter/free\` or \`google/gemma-4-31b-it:free\`) and I'll be able to see everything in it."`,
      char
    );
  }
  const snippet = userPrompt ? userPrompt.slice(0, 70).replace(/\s+/g, ' ') : 'the quiet pause';
  const replies = [
    `*Listens closely as the scene shifts around ${snippet}, tilting their head with a spark of curiosity.* "That changes things, {{user}}. Tell me what you want to do next—and whenever you're ready for live AI responses, tap **Model** below to add a free OpenRouter, Groq, or Ollama endpoint."`,
    `*Sets down their gear and studies you carefully.* "You've got good instincts, {{user}}. Keep steering the story wherever you'd like—you can also edit any message, swipe regenerations, or build your own characters in the **Characters** tab."`,
    `*Glances toward the horizon before turning back with a half-smile.* "Fair enough. Let's see how this plays out, {{user}}. What's your next move?"`,
  ];
  return applyMacros(replies[Math.floor(Math.random() * replies.length)], char);
}

function setGeneratingUI(active) {
  els.btnSend.textContent = active ? 'Stop' : 'Send';
  els.btnSend.classList.toggle('stop', active);
}

async function runGeneration(targetMsg) {
  const char = getActiveCharacter();
  const thread = getActiveThread();

  if (abortController) {
    abortController.abort();
  }
  abortController = new AbortController();
  setGeneratingUI(true);

  const { messages: historyMessages, hasImages } = buildApiMessages(
    char,
    { ...thread, messages: thread.messages.slice(0, -1) },
    Number(state.settings.contextMessages) || 24
  );

  // Demo Mode fallback
  if (state.settings.demoMode) {
    const lastUser = [...thread.messages].reverse().find((m) => m.role === 'user');
    const fullReply = generateDemoReply(
      char,
      lastUser ? getMessageText(lastUser) : '',
      lastUser?.images?.length || 0
    );
    let built = '';
    const words = fullReply.split(' ');
    try {
      for (const word of words) {
        if (abortController.signal.aborted) break;
        built += (built ? ' ' : '') + word;
        setMessageText(targetMsg, built);
        renderChat(true);
        await new Promise((r) => setTimeout(r, 24));
      }
    } finally {
      targetMsg.streaming = false;
      thread.updatedAt = Date.now();
      saveState();
      setGeneratingUI(false);
      abortController = null;
      renderChat(true);
    }
    return;
  }

  const baseUrl = (state.settings.baseUrl || '').replace(/\/+$/, '');
  if (!baseUrl) {
    targetMsg.streaming = false;
    setMessageText(targetMsg, '*No API base URL configured. Open the Model tab to set an endpoint.*');
    saveState();
    setGeneratingUI(false);
    abortController = null;
    renderChat(true);
    return;
  }

  const headers = {
    'Content-Type': 'application/json',
  };
  if (state.settings.apiKey.trim()) {
    headers.Authorization = `Bearer ${state.settings.apiKey.trim()}`;
  }
  if (baseUrl.includes('openrouter.ai')) {
    headers['HTTP-Referer'] = window.location.origin || 'https://storyline.local';
    headers['X-Title'] = 'Storyline Roleplay Chat';
  }

  const body = {
    model: state.settings.model.trim(),
    messages: historyMessages,
    temperature: Number(state.settings.temperature),
    top_p: Number(state.settings.topP),
    max_tokens: Number(state.settings.maxTokens),
    frequency_penalty: Number(state.settings.frequencyPenalty),
    presence_penalty: Number(state.settings.presencePenalty),
    stream: Boolean(state.settings.stream),
  };

  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: abortController.signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status}: ${errText.slice(0, 220)}`);
    }

    const contentType = res.headers.get('content-type') || '';
    if (body.stream && contentType.includes('text/event-stream') && res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let acc = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const json = JSON.parse(payload);
            const delta = json.choices?.[0]?.delta?.content ?? '';
            if (delta) {
              acc += delta;
              setMessageText(targetMsg, acc);
              renderChat(true);
            }
          } catch {
            // Ignore partial/keepalive JSON frames
          }
        }
      }
      if (!acc.trim()) {
        setMessageText(targetMsg, '*The model returned an empty response.*');
      }
    } else {
      const json = await res.json();
      const content = json.choices?.[0]?.message?.content || '*Empty response from model.*';
      setMessageText(targetMsg, content);
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      if (!getMessageText(targetMsg).trim()) {
        setMessageText(targetMsg, '*Generation stopped.*');
      }
    } else {
      const visionHint = hasImages
        ? '\n\n*Tip:* This model may not support image inputs. Try `openrouter/free`, `google/gemma-4-31b-it:free`, or `nvidia/nemotron-3.5-super-vl:free` in the **Model** tab.'
        : '';
      setMessageText(
        targetMsg,
        `*Connection error:* ${err.message}${visionHint}\n\nCheck your endpoint URL, API key, model ID, or CORS settings in the **Model** tab.`
      );
    }
  } finally {
    targetMsg.streaming = false;
    thread.updatedAt = Date.now();
    saveState();
    setGeneratingUI(false);
    abortController = null;
    renderChat(true);
  }
}

async function sendUserMessage() {
  if (abortController) {
    abortController.abort();
    return;
  }

  const text = els.composerInput.value.trim();
  if (!text && !pendingImages.length) return;

  const thread = getActiveThread();
  if (thread.title === 'New Scene' || thread.title === 'Opening Scene') {
    const label = text || 'Shared Image';
    thread.title = label.slice(0, 38) + (label.length > 38 ? '…' : '');
  }

  const userMsg = {
    id: uid('msg'),
    role: 'user',
    variants: [text],
    activeVariant: 0,
    ts: Date.now(),
  };
  if (pendingImages.length) {
    userMsg.images = pendingImages.map((img) => ({ dataUrl: img.dataUrl, name: img.name }));
  }
  thread.messages.push(userMsg);

  pendingImages = [];
  renderPendingImages();

  const assistantMsg = {
    id: uid('msg'),
    role: 'assistant',
    variants: [''],
    activeVariant: 0,
    streaming: true,
    ts: Date.now(),
  };
  thread.messages.push(assistantMsg);

  els.composerInput.value = '';
  autoResizeComposer();
  saveState();
  renderChat(true);
  await runGeneration(assistantMsg);
}

async function regenerateLastAssistant() {
  if (abortController) return;
  const thread = getActiveThread();
  const last = thread.messages[thread.messages.length - 1];
  if (!last || last.role !== 'assistant') return;

  last.variants.push('');
  last.activeVariant = last.variants.length - 1;
  last.streaming = true;
  renderChat(true);
  await runGeneration(last);
}

function autoResizeComposer() {
  els.composerInput.style.height = 'auto';
  els.composerInput.style.height = `${Math.min(els.composerInput.scrollHeight, 140)}px`;
}

// Characters UI
function renderCharacterList() {
  const query = (els.charSearch.value || '').trim().toLowerCase();
  els.charList.innerHTML = '';

  const filtered = state.characters.filter(
    (c) =>
      c.name.toLowerCase().includes(query) ||
      (c.tagline || '').toLowerCase().includes(query)
  );

  if (!filtered.length) {
    els.charList.innerHTML = '<div class="card"><p class="card-desc">No matching characters.</p></div>';
    return;
  }

  filtered.forEach((char) => {
    const count = state.threads.filter((t) => t.characterId === char.id).length;
    const item = document.createElement('div');
    item.className = `char-item ${char.id === state.activeCharacterId ? 'active' : ''}`;

    const avatar = document.createElement('div');
    avatar.className = 'avatar avatar-lg';
    avatar.textContent = char.avatar || '🎭';

    const body = document.createElement('div');
    body.className = 'char-item-body';
    body.innerHTML = `
      <div class="char-name">${escapeHtml(char.name)}</div>
      <div class="char-tagline">${escapeHtml(char.tagline || 'Custom character')}</div>
      <div class="char-meta">${count} chat${count === 1 ? '' : 's'}</div>
    `;
    body.onclick = () => selectCharacter(char.id);

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn-sm';
    editBtn.textContent = 'Edit';
    editBtn.onclick = () => openCharEditor(char);

    item.append(avatar, body, editBtn);
    els.charList.appendChild(item);
  });

  els.personaName.value = state.persona.name || '';
  els.personaBio.value = state.persona.bio || '';
}

function selectCharacter(charId) {
  state.activeCharacterId = charId;
  const char = getActiveCharacter();
  let existing = state.threads
    .filter((t) => t.characterId === charId)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (!existing) {
    existing = createThreadForCharacter(char);
  }
  state.activeThreadId = existing.id;
  saveState();
  switchView('chat');
  renderChat(true);
}

function openCharEditor(char = null) {
  els.charModalTitle.textContent = char ? 'Edit Character' : 'New Character';
  els.editCharId.value = char ? char.id : '';
  els.editCharName.value = char ? char.name : '';
  els.editCharAvatar.value = char ? char.avatar || '🎭' : '✨';
  els.editCharTagline.value = char ? char.tagline || '' : '';
  els.editCharSystem.value = char
    ? char.systemPrompt || ''
    : 'You are {{char}}. Stay in character, use *italics* for actions and "quotes" for dialogue, and respond naturally to {{user}}.';
  els.editCharScenario.value = char ? char.scenario || '' : '';
  els.editCharGreeting.value = char ? char.greeting || '' : '';
  els.btnDeleteChar.style.display = char && state.characters.length > 1 ? 'inline-flex' : 'none';
  els.btnExportChar.style.display = char ? 'inline-flex' : 'none';
  els.charOverlay.classList.add('open');
}

function closeCharEditor() {
  els.charOverlay.classList.remove('open');
}

// Threads Sheet
function openThreadsSheet() {
  const char = getActiveCharacter();
  const threads = state.threads
    .filter((t) => t.characterId === char.id)
    .sort((a, b) => b.updatedAt - a.updatedAt);

  els.threadsList.innerHTML = '';
  threads.forEach((t) => {
    const row = document.createElement('div');
    row.className = `thread-item ${t.id === state.activeThreadId ? 'active' : ''}`;

    const info = document.createElement('div');
    info.className = 'thread-info';
    info.innerHTML = `
      <div class="thread-title">${escapeHtml(t.title)}</div>
      <div class="thread-sub">${t.messages.length} messages · ${new Date(t.updatedAt).toLocaleDateString()}</div>
    `;
    info.onclick = () => {
      state.activeThreadId = t.id;
      saveState();
      els.threadsOverlay.classList.remove('open');
      renderChat(true);
    };

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn btn-sm btn-ghost';
    del.textContent = 'Delete';
    del.onclick = () => {
      state.threads = state.threads.filter((x) => x.id !== t.id);
      if (state.activeThreadId === t.id) {
        const next = state.threads.find((x) => x.characterId === char.id) || createThreadForCharacter(char);
        state.activeThreadId = next.id;
      }
      saveState();
      openThreadsSheet();
      renderChat(true);
    };

    row.append(info, del);
    els.threadsList.appendChild(row);
  });

  els.threadsOverlay.classList.add('open');
}

// Settings UI
function syncSettingsUI() {
  const s = state.settings;
  els.cfgBaseUrl.value = s.baseUrl || '';
  els.cfgApiKey.value = s.apiKey || '';
  els.cfgModel.value = s.model || '';
  els.cfgStream.checked = Boolean(s.stream);
  els.cfgDemo.checked = Boolean(s.demoMode);
  els.cfgTemp.value = s.temperature;
  els.valTemp.textContent = Number(s.temperature).toFixed(2);
  els.cfgTopP.value = s.topP;
  els.valTopP.textContent = Number(s.topP).toFixed(2);
  els.cfgMaxTokens.value = s.maxTokens;
  els.valMaxTokens.textContent = s.maxTokens;
  els.cfgContext.value = s.contextMessages;
  els.valContext.textContent = s.contextMessages;
  els.cfgFreq.value = s.frequencyPenalty;
  els.valFreq.textContent = Number(s.frequencyPenalty).toFixed(2);
  els.cfgPres.value = s.presencePenalty;
  els.valPres.textContent = Number(s.presencePenalty).toFixed(2);
  els.cfgTheme.value = s.theme;
  els.cfgFont.value = s.font;

  els.providerPresets.querySelectorAll('.preset-chip').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.preset === s.preset);
  });
}

function bindSettingsListeners() {
  els.providerPresets.addEventListener('click', (e) => {
    const chip = e.target.closest('.preset-chip');
    if (!chip) return;
    const presetKey = chip.dataset.preset;
    const preset = PROVIDER_PRESETS[presetKey];
    state.settings.preset = presetKey;
    if (presetKey !== 'custom' && preset) {
      state.settings.baseUrl = preset.baseUrl;
      state.settings.model = preset.model;
    }
    if (presetKey === 'ollama' || presetKey === 'lmstudio') {
      state.settings.demoMode = false;
    }
    saveState();
    syncSettingsUI();
    renderHeader();
    showToast(`Preset: ${chip.textContent}`);
  });

  els.cfgBaseUrl.addEventListener('input', () => {
    state.settings.baseUrl = els.cfgBaseUrl.value.trim();
    saveState();
  });

  els.cfgApiKey.addEventListener('input', () => {
    state.settings.apiKey = els.cfgApiKey.value;
    if (state.settings.apiKey.trim() && state.settings.demoMode) {
      state.settings.demoMode = false;
      els.cfgDemo.checked = false;
      renderHeader();
    }
    saveState();
  });

  els.btnToggleKey.addEventListener('click', () => {
    const hidden = els.cfgApiKey.type === 'password';
    els.cfgApiKey.type = hidden ? 'text' : 'password';
    els.btnToggleKey.textContent = hidden ? 'Hide' : 'Show';
  });

  els.cfgModel.addEventListener('input', () => {
    state.settings.model = els.cfgModel.value.trim();
    saveState();
    renderHeader();
  });

  els.cfgModelSelect.addEventListener('change', () => {
    state.settings.model = els.cfgModelSelect.value;
    els.cfgModel.value = state.settings.model;
    saveState();
    renderHeader();
  });

  els.cfgStream.addEventListener('change', () => {
    state.settings.stream = els.cfgStream.checked;
    saveState();
  });

  els.cfgDemo.addEventListener('change', () => {
    state.settings.demoMode = els.cfgDemo.checked;
    saveState();
    renderHeader();
  });

  const sliders = [
    ['cfgTemp', 'valTemp', 'temperature', 2],
    ['cfgTopP', 'valTopP', 'topP', 2],
    ['cfgMaxTokens', 'valMaxTokens', 'maxTokens', 0],
    ['cfgContext', 'valContext', 'contextMessages', 0],
    ['cfgFreq', 'valFreq', 'frequencyPenalty', 2],
    ['cfgPres', 'valPres', 'presencePenalty', 2],
  ];

  sliders.forEach(([inputKey, labelKey, settingKey, decimals]) => {
    els[inputKey].addEventListener('input', () => {
      const v = Number(els[inputKey].value);
      state.settings[settingKey] = v;
      els[labelKey].textContent = decimals ? v.toFixed(decimals) : String(v);
      saveState();
    });
  });

  els.cfgTheme.addEventListener('change', () => {
    state.settings.theme = els.cfgTheme.value;
    saveState();
    applyAppearance();
  });

  els.cfgFont.addEventListener('change', () => {
    state.settings.font = els.cfgFont.value;
    saveState();
    applyAppearance();
  });

  els.btnFetchModels.addEventListener('click', async () => {
    const baseUrl = (state.settings.baseUrl || '').replace(/\/+$/, '');
    if (!baseUrl) {
      showToast('Enter a Base URL first');
      return;
    }
    els.connStatus.className = 'status-pill';
    els.connStatus.textContent = 'Fetching models...';
    try {
      const headers = {};
      if (state.settings.apiKey.trim()) {
        headers.Authorization = `Bearer ${state.settings.apiKey.trim()}`;
      }
      const res = await fetch(`${baseUrl}/models`, { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const rawModels = (json.data || json.models || [])
        .map((m) => m.id || m.name)
        .filter(Boolean);
      if (!rawModels.length) throw new Error('No models listed');

      const isFree = (id) => id === 'openrouter/free' || id.endsWith(':free');
      const freeModels = rawModels.filter(isFree).sort((a, b) => {
        if (a === 'openrouter/free') return -1;
        if (b === 'openrouter/free') return 1;
        return a.localeCompare(b);
      });
      const otherModels = rawModels.filter((id) => !isFree(id)).sort();

      if (freeModels.length && otherModels.length) {
        els.cfgModelSelect.innerHTML =
          `<optgroup label="Free Models ($0)">${freeModels
            .map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`)
            .join('')}</optgroup>` +
          `<optgroup label="Other Models">${otherModels
            .map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`)
            .join('')}</optgroup>`;
      } else {
        const sorted = [...freeModels, ...otherModels];
        els.cfgModelSelect.innerHTML = sorted
          .map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`)
          .join('');
      }

      const allIds = [...freeModels, ...otherModels];
      if (allIds.includes(state.settings.model)) {
        els.cfgModelSelect.value = state.settings.model;
      } else if (freeModels.length) {
        state.settings.model = freeModels[0];
        els.cfgModel.value = freeModels[0];
        els.cfgModelSelect.value = freeModels[0];
        saveState();
        renderHeader();
      }
      els.fetchedModelsWrap.style.display = 'flex';
      els.connStatus.className = 'status-pill ok';
      els.connStatus.textContent = freeModels.length
        ? `Loaded ${freeModels.length} free models (${allIds.length} total).`
        : `Loaded ${allIds.length} models from endpoint.`;
    } catch (err) {
      els.connStatus.className = 'status-pill err';
      els.connStatus.textContent = `Could not fetch models: ${err.message}`;
    }
  });

  els.btnTestConn.addEventListener('click', async () => {
    if (state.settings.demoMode) {
      els.connStatus.className = 'status-pill ok';
      els.connStatus.textContent = 'Demo Mode active — switch off Demo Mode to test a live endpoint.';
      return;
    }
    const baseUrl = (state.settings.baseUrl || '').replace(/\/+$/, '');
    if (!baseUrl) {
      els.connStatus.className = 'status-pill err';
      els.connStatus.textContent = 'Missing Base URL.';
      return;
    }
    const start = performance.now();
    els.connStatus.className = 'status-pill';
    els.connStatus.textContent = 'Testing connection...';
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (state.settings.apiKey.trim()) {
        headers.Authorization = `Bearer ${state.settings.apiKey.trim()}`;
      }
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: state.settings.model.trim(),
          messages: [{ role: 'user', content: 'Say "ok" in one word.' }],
          max_tokens: 8,
        }),
      });
      if (!res.ok) {
        const txt = await res.text();
        throw new Error(`HTTP ${res.status}: ${txt.slice(0, 120)}`);
      }
      const ms = Math.round(performance.now() - start);
      els.connStatus.className = 'status-pill ok';
      els.connStatus.textContent = `Connected to ${state.settings.model} (${ms} ms).`;
    } catch (err) {
      els.connStatus.className = 'status-pill err';
      els.connStatus.textContent = `Failed: ${err.message}`;
    }
  });
}

function downloadJson(data, filename) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// Wire Events
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

els.composerForm.addEventListener('submit', (e) => {
  e.preventDefault();
  sendUserMessage();
});

els.composerInput.addEventListener('input', autoResizeComposer);
els.composerInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && window.innerWidth > 768) {
    e.preventDefault();
    sendUserMessage();
  }
});

els.btnAsterisk.addEventListener('click', () => {
  const ta = els.composerInput;
  const start = ta.selectionStart;
  const end = ta.selectionEnd;
  const val = ta.value;
  if (start !== end) {
    ta.value = `${val.slice(0, start)}*${val.slice(start, end)}*${val.slice(end)}`;
    ta.setSelectionRange(end + 2, end + 2);
  } else {
    ta.value = `${val.slice(0, start)}**${val.slice(end)}`;
    ta.setSelectionRange(start + 1, start + 1);
  }
  ta.focus();
  autoResizeComposer();
});

els.btnOpenModelSetup.addEventListener('click', () => switchView('settings'));
els.btnThreads.addEventListener('click', openThreadsSheet);
els.btnCloseThreads.addEventListener('click', () => els.threadsOverlay.classList.remove('open'));
els.threadsOverlay.addEventListener('click', (e) => {
  if (e.target === els.threadsOverlay) els.threadsOverlay.classList.remove('open');
});

function startFreshChat() {
  const char = getActiveCharacter();
  const thread = createThreadForCharacter(char);
  state.activeThreadId = thread.id;
  saveState();
  els.threadsOverlay.classList.remove('open');
  renderChat(true);
  showToast('Started a new chat');
}

els.btnNewChat.addEventListener('click', startFreshChat);
els.btnSheetNewChat.addEventListener('click', startFreshChat);

els.charSearch.addEventListener('input', renderCharacterList);
els.btnAddChar.addEventListener('click', () => openCharEditor(null));
els.btnCloseChar.addEventListener('click', closeCharEditor);
els.charOverlay.addEventListener('click', (e) => {
  if (e.target === els.charOverlay) closeCharEditor();
});

els.charForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const id = els.editCharId.value;
  const payload = {
    id: id || uid('char'),
    name: els.editCharName.value.trim(),
    avatar: els.editCharAvatar.value.trim() || '🎭',
    tagline: els.editCharTagline.value.trim(),
    systemPrompt: els.editCharSystem.value.trim(),
    scenario: els.editCharScenario.value.trim(),
    greeting: els.editCharGreeting.value.trim(),
  };

  if (id) {
    const idx = state.characters.findIndex((c) => c.id === id);
    if (idx !== -1) state.characters[idx] = payload;
  } else {
    state.characters.unshift(payload);
    state.activeCharacterId = payload.id;
    const thread = createThreadForCharacter(payload);
    state.activeThreadId = thread.id;
  }

  saveState();
  closeCharEditor();
  renderCharacterList();
  renderChat(true);
  showToast(id ? 'Character updated' : 'Character created');
});

els.btnDeleteChar.addEventListener('click', () => {
  const id = els.editCharId.value;
  if (!id || state.characters.length <= 1) return;
  state.characters = state.characters.filter((c) => c.id !== id);
  state.threads = state.threads.filter((t) => t.characterId !== id);
  if (state.activeCharacterId === id) {
    state.activeCharacterId = state.characters[0].id;
    const next = state.threads.find((t) => t.characterId === state.activeCharacterId) || createThreadForCharacter(state.characters[0]);
    state.activeThreadId = next.id;
  }
  saveState();
  closeCharEditor();
  renderCharacterList();
  renderChat(true);
  showToast('Character deleted');
});

els.btnExportChar.addEventListener('click', () => {
  const id = els.editCharId.value;
  const char = state.characters.find((c) => c.id === id);
  if (!char) return;
  downloadJson(char, `${char.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.json`);
});

els.btnImportChar.addEventListener('click', () => els.fileImportChar.click());
els.fileImportChar.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (!parsed.name || !parsed.systemPrompt) throw new Error('Invalid character JSON');
    const imported = {
      id: uid('char'),
      name: String(parsed.name).slice(0, 60),
      avatar: String(parsed.avatar || '🎭').slice(0, 4),
      tagline: String(parsed.tagline || '').slice(0, 100),
      systemPrompt: String(parsed.systemPrompt),
      scenario: String(parsed.scenario || ''),
      greeting: String(parsed.greeting || '*Waves hello.*'),
    };
    state.characters.unshift(imported);
    saveState();
    renderCharacterList();
    showToast(`Imported ${imported.name}`);
  } catch {
    showToast('Invalid character file');
  } finally {
    e.target.value = '';
  }
});

els.btnSavePersona.addEventListener('click', () => {
  state.persona.name = els.personaName.value.trim() || 'Traveler';
  state.persona.bio = els.personaBio.value.trim();
  saveState();
  renderChat(false);
  showToast('Persona saved');
});

els.btnExportAll.addEventListener('click', () => {
  const safeCopy = structuredClone(state);
  safeCopy.settings.apiKey = '';
  downloadJson(safeCopy, 'storyline-backup.json');
  showToast('Backup exported (API key excluded)');
});

els.btnImportAll.addEventListener('click', () => els.fileImportAll.click());
els.fileImportAll.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (!Array.isArray(parsed.characters) || !Array.isArray(parsed.threads)) {
      throw new Error('Invalid backup');
    }
    const existingKey = state.settings.apiKey;
    state = {
      ...createDefaultState(),
      ...parsed,
      settings: {
        ...createDefaultState().settings,
        ...(parsed.settings || {}),
        apiKey: parsed.settings?.apiKey || existingKey,
      },
    };
    saveState();
    applyAppearance();
    syncSettingsUI();
    renderCharacterList();
    renderChat(true);
    showToast('Backup restored');
  } catch {
    showToast('Invalid backup file');
  } finally {
    e.target.value = '';
  }
});

els.btnResetAll.addEventListener('click', () => {
  if (!confirm('Reset characters, chats, and settings to defaults?')) return;
  state = createDefaultState();
  saveState();
  applyAppearance();
  syncSettingsUI();
  renderCharacterList();
  renderChat(true);
  showToast('Reset complete');
});

// Image Attachments (client-side compression for fast uploads & localStorage safety)
function openLightbox(src) {
  els.lightboxImg.src = src;
  els.imageLightbox.classList.add('open');
}

els.imageLightbox.addEventListener('click', () => {
  els.imageLightbox.classList.remove('open');
  els.lightboxImg.src = '';
});

function renderPendingImages() {
  els.pendingImages.innerHTML = '';
  els.pendingImages.classList.toggle('has-items', pendingImages.length > 0);
  pendingImages.forEach((img, idx) => {
    const wrap = document.createElement('div');
    wrap.className = 'pending-thumb';
    const el = document.createElement('img');
    el.src = img.dataUrl;
    el.alt = img.name || 'Attachment';
    el.onclick = () => openLightbox(img.dataUrl);

    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'pending-thumb-remove';
    rm.textContent = '×';
    rm.setAttribute('aria-label', 'Remove image');
    rm.onclick = () => {
      pendingImages.splice(idx, 1);
      renderPendingImages();
    };

    wrap.append(el, rm);
    els.pendingImages.appendChild(wrap);
  });
}

function compressImageFile(file, maxDim = 1024, quality = 0.78) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file'));
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width >= height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve({ dataUrl, name: file.name || 'image.jpg' });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

async function addImageFiles(fileList) {
  const files = Array.from(fileList || []).filter(
    (f) => !f.type || f.type.startsWith('image/')
  );
  if (!files.length) return;
  const remaining = MAX_PENDING_IMAGES - pendingImages.length;
  if (remaining <= 0) {
    showToast(`Up to ${MAX_PENDING_IMAGES} images per message`);
    return;
  }
  const toProcess = files.slice(0, remaining);
  let added = 0;
  for (const file of toProcess) {
    try {
      const compressed = await compressImageFile(file);
      pendingImages.push(compressed);
      added++;
    } catch {
      showToast(`Skipped unreadable image: ${file.name}`);
    }
  }
  renderPendingImages();
  if (added > 0) {
    showToast(`Attached ${added} image${added === 1 ? '' : 's'}`);
  }
}

els.fileAttachImage.addEventListener('change', async (e) => {
  await addImageFiles(e.target.files);
  e.target.value = '';
});

els.composerInput.addEventListener('paste', async (e) => {
  const items = Array.from(e.clipboardData?.items || []);
  const imgFiles = items
    .filter((item) => item.type.startsWith('image/'))
    .map((item) => item.getAsFile())
    .filter(Boolean);
  if (imgFiles.length) {
    await addImageFiles(imgFiles);
  }
});

// Service Worker Registration
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// Init
bindSettingsListeners();
applyAppearance();
syncSettingsUI();
renderChat(true);
