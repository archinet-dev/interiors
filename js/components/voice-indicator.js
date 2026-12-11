// components/voice-indicator.js — <voice-indicator> custom element (Pass 2 / 10 / 14).
//
// Container-aware live AI voice co-pilot: crisp SVG mic/camera icons, animated 5-bar waveform
// during listening/thinking/speaking, live transcript log, and walk-around camera scan toggle.

import { getState, subscribe } from "../state.js";
import { startVoiceSession, stopVoiceSession, startRoomScan, stopRoomScan } from "../actions/voiceSession.js";

const STATUS_LABEL = {
  idle: "Tap to talk",
  listening: "Listening…",
  thinking: "Working in Studio…",
  speaking: "Speaking…",
};

const sheet = new CSSStyleSheet();
sheet.replaceSync(`
  :host { display: block; container-type: inline-size; container-name: voice; }
  .panel {
    display: flex; flex-direction: column; gap: 12px;
    padding: 14px 15px; border: 1px solid var(--line, #d4d4cf);
    border-radius: var(--radius-card, 14px); background: var(--frame, #fff);
    transition: border-color 0.2s ease, box-shadow 0.2s ease;
  }
  .panel[data-active="true"] {
    border-color: color-mix(in oklch, var(--accent, #36c) 65%, var(--line, #d4d4cf));
    box-shadow: 0 4px 16px color-mix(in oklch, var(--accent, #36c) 14%, transparent);
  }
  .row { display: flex; align-items: center; gap: 12px; }
  .mic {
    width: 48px; height: 48px; border-radius: 50%; flex: 0 0 auto;
    border: 1.5px solid var(--accent, #36c); background: var(--accent-fill, #eef);
    color: var(--accent, #36c); cursor: pointer; display: grid; place-items: center;
    transition: background-color 0.18s ease, color 0.18s ease, transform 0.16s ease;
  }
  .mic svg, .scan svg {
    width: 19px; height: 19px; fill: none; stroke: currentColor;
    stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round;
  }
  .scan svg { width: 14px; height: 14px; }
  .mic[aria-pressed="true"] { background: var(--accent, #36c); color: var(--on-accent, #fff); }
  .mic:focus-visible, .scan:focus-visible { outline: 2px solid var(--accent, #36c); outline-offset: 2px; }
  .meta { min-width: 0; flex: 1; }
  .status-line { display: flex; align-items: center; gap: 8px; }
  .status { font: 600 13px/1.2 var(--font-sans, system-ui); color: var(--ink, #2c2c29); }
  .sub { font-size: 11.5px; color: var(--soft, #76766f); margin-top: 2px; }

  /* Live 5-bar voice waveform visualizer (Pass 14) */
  .wave {
    display: inline-flex; align-items: center; gap: 2.5px; height: 14px;
    opacity: 0; transition: opacity 0.2s ease;
  }
  .wave[data-on="true"] { opacity: 1; }
  .wave i {
    display: block; width: 2.5px; height: 4px; border-radius: 2px;
    background: var(--accent, #36c);
    animation: wave-bar 0.9s ease-in-out infinite alternate;
  }
  .wave i:nth-child(2) { animation-delay: 0.14s; }
  .wave i:nth-child(3) { animation-delay: 0.28s; }
  .wave i:nth-child(4) { animation-delay: 0.42s; }
  .wave i:nth-child(5) { animation-delay: 0.56s; }
  @keyframes wave-bar {
    from { height: 4px; opacity: 0.55; }
    to { height: 14px; opacity: 1; }
  }

  .scan {
    margin-left: auto; flex: 0 0 auto;
    display: inline-flex; align-items: center; gap: 5px;
    font: 600 11.5px/1 var(--font-sans, system-ui);
    color: var(--accent, #36c); background: var(--frame, #fff);
    border: 1.5px solid var(--accent, #36c); border-radius: 20px;
    padding: 8px 11px; cursor: pointer;
  }
  .scan[aria-pressed="true"] { background: var(--accent, #36c); color: var(--on-accent, #fff); }
  .scan[hidden] { display: none; }

  @container voice (max-width: 340px) {
    .row { flex-wrap: wrap; }
    .scan { margin-left: 0; width: 100%; justify-content: center; }
  }

  .mic[data-state="listening"] { animation: pulse 1.4s ease-out infinite; }
  @keyframes pulse {
    0% { box-shadow: 0 0 0 0 color-mix(in oklch, var(--accent, #36c) 45%, transparent); }
    100% { box-shadow: 0 0 0 13px transparent; }
  }
  .transcript {
    display: flex; flex-direction: column; gap: 6px;
    max-height: 180px; overflow-y: auto; font-size: 12.5px;
  }
  .transcript:empty { display: none; }
  .line { display: flex; flex-direction: column; max-width: 88%; line-height: 1.4; }
  .line .who { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  .line .text { padding: 7px 10px; border-radius: 12px; }
  .line.user { align-self: flex-end; }
  .line.user .text { background: var(--accent, #36c); color: var(--on-accent, #fff); border-bottom-right-radius: 4px; }
  .line.agent { align-self: flex-start; }
  .line.agent .text { background: var(--accent-fill, #eef); color: var(--ink, #2c2c29); border-bottom-left-radius: 4px; }
  .line.tool { align-self: center; max-width: 100%; }
  .line.tool .text {
    background: var(--bg, #ecece8); color: var(--accent, #36c);
    font: 600 11px/1.3 var(--font-mono, monospace); padding: 4px 9px; border-radius: 999px;
  }
  @media (prefers-reduced-motion: reduce) {
    .mic, .wave i { animation: none !important; }
    .wave[data-on="true"] i { height: 8px; }
  }
`);

class VoiceIndicator extends HTMLElement {
  #unsub = null;
  #lastTranscriptLen = -1;
  #lastStatus = null;
  #lastVoiceActive = null;
  #onMicClick = null;
  #onScanClick = null;

  constructor() {
    super();
    const root = this.attachShadow({ mode: "open" });
    root.adoptedStyleSheets = [sheet];
    root.innerHTML = `
      <div class="panel" data-active="false">
        <div class="row">
          <button class="mic" type="button" aria-pressed="false" aria-label="Toggle voice assistant">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="9" y="2" width="6" height="12" rx="3" />
              <path d="M5 10a7 7 0 0 0 14 0" />
              <line x1="12" y1="17" x2="12" y2="21" />
              <line x1="8" y1="21" x2="16" y2="21" />
            </svg>
          </button>
          <div class="meta">
            <div class="status-line">
              <div class="status">Tap to talk</div>
              <span class="wave" data-on="false" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
            </div>
            <div class="sub">Gemini 4 Live — edit, layer, draft CAD, or build 3D by voice.</div>
          </div>
          <button class="scan" type="button" aria-pressed="false" hidden>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M23 7l-7 5 7 5V7z" />
              <rect x="1" y="5" width="15" height="14" rx="2" />
            </svg>
            <span class="scan-label">Show room</span>
          </button>
        </div>
        <div class="transcript" role="log" aria-live="polite"></div>
      </div>
    `;
    this.$panel = root.querySelector(".panel");
    this.$mic = root.querySelector(".mic");
    this.$scan = root.querySelector(".scan");
    this.$scanLabel = root.querySelector(".scan-label");
    this.$status = root.querySelector(".status");
    this.$wave = root.querySelector(".wave");
    this.$transcript = root.querySelector(".transcript");
  }

  connectedCallback() {
    this.#onMicClick ??= () => {
      const { voiceActive } = getState();
      if (voiceActive) stopVoiceSession();
      else startVoiceSession();
    };
    this.$mic.addEventListener("click", this.#onMicClick);
    this.#onScanClick ??= () => {
      if (getState().scanActive) stopRoomScan();
      else startRoomScan();
    };
    this.$scan.addEventListener("click", this.#onScanClick);
    this.#unsub = subscribe((s) => this.render(s));
    this.render(getState());
  }

  disconnectedCallback() {
    this.$mic.removeEventListener("click", this.#onMicClick);
    this.$scan.removeEventListener("click", this.#onScanClick);
    this.#unsub?.();
  }

  render(state) {
    if (state.voiceStatus !== this.#lastStatus || state.voiceActive !== this.#lastVoiceActive) {
      this.$status.textContent = STATUS_LABEL[state.voiceStatus] || "Tap to talk";
      this.$mic.setAttribute("aria-pressed", String(state.voiceActive));
      this.$mic.dataset.state = state.voiceActive ? state.voiceStatus : "idle";
      this.$panel.dataset.active = String(state.voiceActive);
      this.$wave.dataset.on = String(state.voiceActive && state.voiceStatus !== "idle");
      this.#lastStatus = state.voiceStatus;
      this.#lastVoiceActive = state.voiceActive;
    }

    this.$scan.hidden = !state.voiceActive;
    this.$scan.setAttribute("aria-pressed", String(state.scanActive));
    this.$scanLabel.textContent = state.scanActive ? "Stop scan" : "Show room";

    if (state.voiceTranscript.length !== this.#lastTranscriptLen) {
      this.#renderTranscript(state.voiceTranscript);
      this.#lastTranscriptLen = state.voiceTranscript.length;
    } else if (state.voiceTranscript.length) {
      const last = state.voiceTranscript[state.voiceTranscript.length - 1];
      const lastEl = this.$transcript.lastElementChild;
      if (lastEl) lastEl.querySelector(".text").textContent = last.text;
    }
  }

  #renderTranscript(list) {
    this.$transcript.replaceChildren();
    for (const entry of list) {
      const line = document.createElement("div");
      line.className = `line ${entry.role}`;
      const who = document.createElement("span");
      who.className = "who";
      who.textContent = entry.role === "agent" ? "AI" : entry.role;
      const text = document.createElement("span");
      text.className = "text";
      text.textContent = entry.text;
      line.append(who, text);
      this.$transcript.append(line);
    }
    this.$transcript.scrollTop = this.$transcript.scrollHeight;
  }
}

customElements.define("voice-indicator", VoiceIndicator);
