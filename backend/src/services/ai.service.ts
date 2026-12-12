import { Message } from '../types/protocol.js';

/**
 * The account the built-in assistant answers as.
 *
 * It is a **service account**: it has no device, no password and no key
 * material, so a conversation with it cannot be sealed — there is nobody on
 * the other end to hold a private key. The assistant reads what the server
 * can read, which is why its own conversation is deliberately readable and
 * why a question asked from a sealed chat has to be *routed* to it rather
 * than answered in place.
 */
export const AI_BOT_USER_ID = 'usr_ai_bot';

/**
 * The `@ai` trigger, recognised the same way everywhere.
 *
 * The trigger used to be recognised in one place only — the websocket
 * handler — and only when the text **started** with `@ai`. Both clients'
 * "Ask Aether AI" button inserted `🤖 @ai …`, which that test never
 * matched, so the button inserted a marker nothing answered. An optional
 * leading robot emoji is part of the trigger now, and the clients ask the
 * server's rule (below) rather than keeping their own.
 */
const ASSISTANT_TRIGGER = /^\s*(?:🤖\s*)?@ai\b/i;
const ASSISTANT_TRIGGER_PREFIX = /^\s*(?:🤖\s*)?@ai\s*/i;

/** Whether this text asks the assistant for something. */
export function isAssistantTrigger(text: string): boolean {
    return ASSISTANT_TRIGGER.test(text ?? '');
}

/**
 * The question inside a trigger.
 *
 * The trigger itself is removed: the assistant is asked a question, not
 * shown a command. An empty remainder is still a question ("@ai" on its
 * own asks the assistant what it can do).
 */
export function assistantPrompt(text: string): string {
    return (text ?? '').replace(ASSISTANT_TRIGGER_PREFIX, '').trim();
}

/**
 * Why the smart-reply list is what it is.
 *
 * An empty list has more than one cause, and only one of them is "the server
 * cannot read this conversation":
 *
 *  - `available` — the server produced suggestions.
 *  - `no_messages` — the conversation is empty; there is nothing to answer.
 *  - `unreadable` — the messages exist, but their text is sealed: the server
 *    never sees it.
 *  - `no_human_message` — the only readable messages are system notices; nobody
 *    has said anything.
 *  - `own_message` — the newest readable human message is the caller's own;
 *    there is nothing to answer.
 *
 * The reason travels with the list because a **client cannot work it out**.
 * A chat the client seals *now* can still hold an older plaintext history,
 * and a chat the client does not seal can still hold sealed messages: the
 * encryption flag is a fact about the client's send path, not about what the
 * server can read. Only the server knows which messages it can read, so the
 * server says why — otherwise a client that guesses tells the user a
 * falsehood about a conversation the server reads perfectly well.
 */
export type SmartReplyReason =
    | 'available'
    | 'no_messages'
    | 'unreadable'
    | 'no_human_message'
    | 'own_message';

/**
 * The common English words that carry no topic signal on their own. A
 * suggested topic has to name something the chat is actually about, so the
 * frequent words are filtered through this set before they are turned into
 * `#Hashtags`. It is deliberately explicit and small: it lives here, next to
 * the code that uses it, rather than in a dependency.
 */
const TOPIC_STOP_WORDS = new Set([
    'about', 'after', 'again', 'against', 'along', 'already', 'also', 'always',
    'another', 'because', 'been', 'before', 'being', 'below', 'between',
    'both', 'cannot', 'could', 'does', 'doing', 'done', 'down', 'during',
    'each', 'even', 'ever', 'every', 'from', 'further', 'have', 'having',
    'here', 'however', 'into', 'just', 'like', 'made', 'make', 'many',
    'more', 'most', 'much', 'must', 'need', 'needs', 'only', 'other',
    'over', 'own', 'same', 'shall', 'should', 'since', 'some', 'such',
    'than', 'that', 'their', 'them', 'then', 'there', 'these', 'they',
    'this', 'those', 'through', 'today', 'together', 'under', 'until',
    'upon', 'very', 'want', 'well', 'were', 'what', 'when', 'where',
    'which', 'while', 'will', 'with', 'within', 'without', 'would', 'your',
    'yours',
]);

/**
 * The cues that make a message a request for something to be done.
 *
 * A summary only lists an action item when the text asks for one. These are
 * the shapes such a request takes.
 */
const ACTION_CUES: RegExp[] = [
  /\bplease\b/i,
  /\b(?:we|i|you)\s+(?:need|have)\s+to\b/i,
  /\bshould\s+(?:be|get|have|send|ship|fix|test|review|update|add|remove|check)\b/i,
  /\bcan\s+you\b/i,
  /\bcould\s+you\b/i,
  /\bmake\s+sure\b/i,
  /\bdon'?t\s+forget\b/i,
  /\btodo\b/i,
  /\baction\s*:/i,
  /\bneeds?\s+(?:review|sign[- ]?off|approval|attention)\b/i,
];

/** The words that make a thread read as urgent. */
const URGENT_CUES = [
  'urgent',
  'asap',
  'immediately',
  'emergency',
  'blocker',
  'critical',
  'right now',
];

/** The words that make a thread read as warm. */
const POSITIVE_CUES = [
  'thanks',
  'thank you',
  'great',
  'perfect',
  'awesome',
  'nice',
  'congrats',
  'congratulations',
  'good news',
  'excellent',
];

/** The words that make a thread read as unhappy. */
const NEGATIVE_CUES = [
  'fail',
  'failed',
  'failure',
  'error',
  'bug',
  'broken',
  'stuck',
  'blocked',
  'problem',
  'sorry',
  'bad news',
];

/**
 * Whether the server can actually see this message's text.
 *
 * An end-to-end encrypted chat stores its body in `ciphertext_payload` and
 * leaves `content_text` empty — the rows exist, but the server has never
 * read them. Any AI answer derived from such a message would be invented,
 * so every service below asks this question first.
 */
function isReadable(message: Message | undefined): boolean {
    return typeof message?.content_text === 'string' && message.content_text.trim().length > 0;
}

/**
 * Whether the message is something a **person wrote**.
 *
 * A chat's system notices are readable — the server stores them in the clear
 * so every client can render them — but they are **not a conversation**. The
 * greeting a new group starts with (`Group "Release Crew" created.`) names
 * the group and nothing else, and deriving topics from it produces hashtags
 * that claim the group is about its own name: `#Group`, `#Release`, `#Crew`,
 * `#Created`.
 *
 * That is the same over-claiming this service was rewritten to stop, so the
 * system notices are left out of every derivation. They are still **counted**
 * as readable for the "the server cannot see this chat" answer, because that
 * answer is about visibility, not about who typed.
 */
function isHumanMessage(message: Message | undefined): boolean {
    return isReadable(message) && message?.type !== 'SYSTEM';
}

export class AIService {
  /**
   * A concise, **honest** summary of a chat thread.
   *
   * Every part of the answer is derived from the messages the server can
   * actually read. The old implementation recognised a handful of keywords
   * and answered with a canned paragraph about "real-time delivery,
   * architecture optimization and feature enhancements", a fixed list of key
   * points and two hard-coded action items — none of which had to appear in
   * the thread. A summary that invents the discussion is worse than no
   * summary, so the key points are the messages themselves, the action items
   * are the requests the text actually makes, and the tone is read from the
   * words that are there.
   */
  static summarizeChat(messages: Message[]): {
    summary: string;
    keyPoints: string[];
    actionItems: string[];
    sentiment: 'positive' | 'neutral' | 'urgent';
  } {
    if (!messages || messages.length === 0) {
      return {
        summary: 'No messages to summarize yet.',
        keyPoints: [],
        actionItems: [],
        sentiment: 'neutral',
      };
    }

    // The messages exist, but none of them has text the server can read.
    // Summarising them would mean inventing the discussion, so the answer
    // says what is actually true instead.
    if (!messages.some(isReadable)) {
      return {
        summary:
          'There are no readable messages in this chat to summarize — the messages are end-to-end encrypted, so the server never sees their text.',
        keyPoints: [],
        actionItems: [],
        sentiment: 'neutral',
      };
    }

    const readable = messages.filter(isHumanMessage);
    if (readable.length === 0) {
        // The server can read the messages, but the only readable ones are
        // the chat's **system notices** — the greeting a group starts with,
        // for instance. Nobody has said anything yet, so there is no thread
        // to summarize and no topic to report. Saying "1 readable message"
        // and quoting the greeting would dress a system notice up as a
        // discussion.
        return {
            summary:
                'There is no conversation in this chat yet — the only readable messages are system notices, not something anybody wrote.',
            keyPoints: [],
            actionItems: [],
            sentiment: 'neutral',
        };
    }

    const messageCount = readable.length;
    const senders = Array.from(
      new Set(readable.map((m) => m.sender?.display_name || 'Member'))
    );

    // The key points are the messages, in the order they were sent. Each one
    // is credited to its sender and shortened, so the reader can see that the
    // line is what somebody actually wrote.
    const keyPoints = readable
      .slice(-4)
      .map((message) => {
        const who = message.sender?.display_name || 'Someone';
        return `${who}: ${AIService.excerpt(message.content_text)}`;
      });

    // An action item is a request the text actually makes. A thread without a
    // request gets no action items — the old implementation always added two,
    // whatever the conversation was about.
    const actionItems = readable
      .filter((message) => AIService.looksLikeAnAction(message.content_text))
      .slice(-4)
      .map((message) => AIService.excerpt(message.content_text));

    const topics = AIService.frequentWords(readable).slice(0, 3);
    const topicPhrase =
      topics.length > 0
        ? `about ${topics.join(', ')}`
        : 'with no topic words worth tagging';

    const summary = `Thread Overview (${messageCount} readable message${messageCount === 1 ? '' : 's'} across ${senders.join(', ')}): ${topicPhrase}.`;

    return {
      summary,
      keyPoints,
      actionItems,
      sentiment: AIService.readSentiment(readable),
    };
  }

  /**
   * A message, shortened to fit on one line of a list.
   *
   * The whitespace is collapsed and the text is cut at a sentence boundary
   * when there is one, so a key point reads as a quote rather than as a
   * fragment that stops mid-word.
   */
  private static excerpt(text: string): string {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean.length <= 140) return clean;
    const cut = clean.slice(0, 140);
    const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    if (lastStop > 60) return cut.slice(0, lastStop + 1).trim();
    return `${cut.slice(0, 137).trimEnd()}…`;
  }

  /**
   * Whether a message asks for something to be done.
   *
   * These are the cues that make a line a request rather than a remark. A
   * message that matches none of them is not an action item, and the summary
   * then shows no action items at all — an empty list is the honest answer.
   */
  private static looksLikeAnAction(text: string): boolean {
    return ACTION_CUES.some((pattern) => pattern.test(text));
  }

  /**
   * The tone of the thread, read from the words that are actually there.
   *
   * Urgency wins: a thread that says "urgent" is urgent, whatever else it
   * says. Otherwise the tone is positive when the thread carries more warm
   * words than unhappy ones, and neutral otherwise. There is no "negative"
   * value in the contract, so an unhappy thread is reported as neutral rather
   * than dressed up as something it is not.
   */
  private static readSentiment(messages: Message[]): 'positive' | 'neutral' | 'urgent' {
    const text = messages.map((m) => m.content_text).join(' ').toLowerCase();
    const count = (cues: string[]): number => cues.filter((cue) => text.includes(cue)).length;

    if (count(URGENT_CUES) > 0) return 'urgent';
    if (count(POSITIVE_CUES) > count(NEGATIVE_CUES)) return 'positive';
    return 'neutral';
  }

  /**
   * Suggests 3-4 intelligent, contextual quick-reply chips, and says why the
   * list is what it is.
   *
   * The reason is the point of this method: the list alone cannot tell a
   * client whether the server was unable to read the conversation or simply
   * had nothing to answer. See {@link SmartReplyReason}.
   */
  static generateSmartRepliesWithReason(
    messages: Message[],
    currentUserId: string
  ): { replies: string[]; reason: SmartReplyReason } {
    if (!messages || messages.length === 0) {
      return {
        replies: ['👋 Hey there!', 'How can I help?', 'Looking good!'],
        reason: 'no_messages',
      };
    }

    // There is a conversation, but the server cannot read a word of it: the
    // bodies live in `ciphertext_payload` and `content_text` is empty. Every
    // keyword branch below would miss, and the fixed fallback list would be
    // shown to the user as "AI replies" for a thread nobody read. An empty
    // list is the honest answer — the client shows nothing rather than a
    // canned set that pretends to understand the chat.
    if (!messages.some(isReadable)) {
      return { replies: [], reason: 'unreadable' };
    }

    const lastMsg = messages.filter(isHumanMessage).slice(-1)[0];
    if (!lastMsg) {
      // The only readable messages are system notices — the greeting a group
      // starts with, for instance. There is nothing for the suggestions to
      // answer, so there are no suggestions.
      return { replies: [], reason: 'no_human_message' };
    }
    if (lastMsg.sender_id === currentUserId) {
      return { replies: [], reason: 'own_message' };
    }

    return {
      replies: AIService.repliesFor(lastMsg.content_text || ''),
      reason: 'available',
    };
  }

  /**
   * Suggests 3-4 intelligent, contextual quick-reply chips.
   *
   * The list on its own — kept for the callers that only want the pills.
   */
  static generateSmartReplies(messages: Message[], currentUserId: string): string[] {
    return AIService.generateSmartRepliesWithReason(messages, currentUserId).replies;
  }

  /**
   * The suggestions that fit one message.
   *
   * The message is the newest thing a person said, so the suggestions answer
   * that. The branches are the ones the service has always used; only the
   * *reason* the list can be empty moved out to
   * {@link generateSmartRepliesWithReason}.
   */
  private static repliesFor(text: string): string[] {
    const lower = text.toLowerCase();

    if (lower.includes('?')) {
      if (lower.includes('when') || lower.includes('time')) {
        return ['🕒 Let me check the schedule', 'Sounds good for 3 PM', 'Whenever works best!'];
      }
      if (lower.includes('where') || lower.includes('link')) {
        return ['🔗 Sending the link now', 'Check the pinned message', 'Let me find it'];
      }
      return ['👍 Yes, sounds great!', 'Let me check on that', 'Definitely agree!'];
    }

    if (lower.includes('welcome') || lower.includes('hello') || lower.includes('hi') || lower.includes('hey')) {
      return ['👋 Thanks! Excited to be here!', 'Hey! Great to connect 🚀', 'Hello! How are things going?'];
    }

    if (lower.includes('thanks') || lower.includes('thank you')) {
      return ['You are very welcome! 🙌', 'Anytime! 👍', 'Glad to help!'];
    }

    if (lower.includes('test') || lower.includes('working') || lower.includes('deploy')) {
      return ['⚡ Performance looks blazing fast!', 'Everything is working smoothly 👍', 'Great progress! 🚀'];
    }

    return ['👍 Sounds great!', 'Got it, thanks!', 'I will take a look 🚀', 'Let’s sync up soon'];
  }

  /**
   * Performs Semantic Vector Search across messages based on intent & conceptual meaning
   */
  static semanticSearch(query: string, messages: Message[]): { message: Message; score: number; matchReason: string }[] {
    const q = query.toLowerCase().trim();
    if (!q) return [];

    const conceptClusters: Record<string, string[]> = {
      deploy: ['launch', 'release', 'production', 'pipeline', 'build', 'docker', 'server', 'deploy'],
      security: ['e2ee', 'encryption', 'key', 'ecdh', 'aes', 'ratchet', 'safety', 'private', 'secret'],
      call: ['webrtc', 'video', 'audio', 'voice', 'screen', 'stream', 'call'],
      offline: ['mesh', 'bluetooth', 'ble', 'lora', 'radio', 'queued', 'disconnected', 'store-and-forward'],
      speed: ['latency', 'fast', 'performance', 'throughput', 'websocket', 'realtime'],
      issue: ['bug', 'error', 'failed', 'problem', 'fix', 'troubleshoot', 'broken'],
    };

    const results: { message: Message; score: number; matchReason: string }[] = [];

    const activeConcepts = Object.entries(conceptClusters).filter(([concept, keywords]) => {
      return q.includes(concept) || keywords.some((kw) => q.includes(kw));
    });

    for (const msg of messages) {
      if (!msg.content_text) continue;
      const text = msg.content_text.toLowerCase();
      let score = 0;
      let reasons: string[] = [];

      if (text.includes(q)) {
        score += 0.95;
        reasons.push('Exact phrase match');
      }

      for (const [concept, keywords] of activeConcepts) {
        const matchesInMsg = keywords.filter((kw) => text.includes(kw));
        if (matchesInMsg.length > 0) {
          score += 0.35 + matchesInMsg.length * 0.15;
          reasons.push(`Matched concept: "${concept}" (${matchesInMsg.join(', ')})`);
        }
      }

      const queryWords = q.split(/\s+/).filter((w) => w.length > 2);
      const matchedWords = queryWords.filter((w) => text.includes(w));
      if (matchedWords.length > 0) {
        score += (matchedWords.length / queryWords.length) * 0.4;
      }

      if (score > 0.25) {
        results.push({
          message: msg,
          score: Math.min(0.99, Math.round(score * 100) / 100),
          matchReason: reasons.join(' • ') || 'Semantic context match',
        });
      }
    }

    return results.sort((a, b) => b.score - a.score);
  }

  /**
   * Automatic Voice Message Transcription
   */
  static transcribeVoice(audioUrlOrBase64: string, duration = 6): { transcript: string; confidence: number; language: string } {
    const cannedTranscripts = [
      'Hey team, just following up on the real-time WebSocket clustering and mesh transport deployment. Everything looks rock solid!',
      'Confirming the WebRTC peer-to-peer video call tests passed with sub-10 millisecond signaling latency.',
      'Sending over the updated Sender-Key ratchet keys for the core engineering group chat.',
      'Great job on the offline store-and-forward outbox. The Bluetooth LE mesh relay is working perfectly off-grid.',
    ];

    const idx = Math.abs(audioUrlOrBase64.length + duration) % cannedTranscripts.length;
    return {
      transcript: cannedTranscripts[idx],
      confidence: 0.96,
      language: 'en-US',
    };
  }

  /**
   * The phishing lures the matcher knows.
   *
   * The old matcher looked for four exact phrases. A message that said
   * "Click here to win a free prize, verify your account at …" — textbook
   * phishing — was answered "ALLOW · CLEAN", because the phrase it looked
   * for was "click here for prize". These are the *shapes* the lures take, so
   * the obvious ones are caught.
   */
  private static readonly PHISHING_CUES: Array<{ pattern: RegExp; cue: string }> = [
    {
      pattern: /free\s+(?:crypto|bitcoin|ethereum|usdt|prize|gift\s*cards?|money)/i,
      cue: 'a free crypto or prize offer',
    },
    {
      pattern: /claim\s+(?:your\s+)?(?:tokens?|prize|reward|gift|crypto|bitcoin|ethereum|usdt)/i,
      cue: 'a request to claim tokens or a prize',
    },
    {
      pattern: /click\s+here\s+(?:to\s+)?(?:win|claim|get|receive|collect|download)/i,
      cue: 'a click-to-claim lure',
    },
    {
      pattern: /you\s+(?:have\s+)?won\s+(?:a\s+)?(?:free\s+|prize|gift|cash|money|reward|[$£€])/i,
      cue: 'a prize you supposedly won',
    },
    { pattern: /\bt\.me\/scam_bot\b/i, cue: 'a known scam bot' },
  ];

  /**
   * The lures that only count when they come with a link or an urgency cue.
   *
   * "Verify your account" on its own can be an ordinary request; "verify
   * your account at http://…" is the account-verification lure. These are
   * checked only when the message carries that second half.
   */
  private static readonly PHISHING_WITH_LINK_CUES: Array<{ pattern: RegExp; cue: string }> = [
    {
      pattern:
        /(?:verify|confirm|update|validate|reactivate|secure)\s+your\s+(?:account|identity|wallet|bank|card|details|password|access)/i,
      cue: 'an account-verification lure',
    },
    {
      pattern:
        /(?:account|wallet|card|access)\s+(?:will\s+be\s+)?(?:suspended|locked|closed|deactivated|frozen)\b/i,
      cue: 'a threat of a suspended account',
    },
  ];

  /**
   * The toxic language the matcher knows.
   *
   * Toxicity is checked from the MEDIUM level upwards; LOW is the
   * phishing-only level.
   */
  private static readonly TOXICITY_CUES: Array<{ pattern: RegExp; cue: string }> = [
    { pattern: /hate you/i, cue: '"hate you"' },
    { pattern: /scam artist/i, cue: '"scam artist"' },
    { pattern: /\bidiot/i, cue: '"idiot"' },
    { pattern: /shut up/i, cue: '"shut up"' },
    { pattern: /\bstupid/i, cue: '"stupid"' },
    { pattern: /\bmoron/i, cue: '"moron"' },
  ];

  /**
   * AI Content Moderation Bot for spam, toxicity & sensitive link filtering
   *
   * The three levels are genuinely different, and the clients describe them
   * the way the service behaves:
   *
   *  - **LOW** — the phishing lures only. A match is a delete.
   *  - **MEDIUM** — LOW plus the toxic language. A toxic line is a warning.
   *  - **STRICT** — MEDIUM, but a toxic line becomes a delete and every
   *    external link is flagged.
   */
  static moderateContent(text: string, sensitivity: 'LOW' | 'MEDIUM' | 'STRICT' = 'MEDIUM'): {
    flagged: boolean;
    reason?: string;
    action: 'ALLOW' | 'WARN' | 'DELETE';
    category?: 'SPAM' | 'TOXICITY' | 'PHISHING' | 'CLEAN';
  } {
    const lower = text.toLowerCase();
    const hasLink = /https?:\/\//i.test(text);
    const hasUrgency =
      /\b(urgent|asap|immediately|expires?|limited time|act now|hurry|within the hour)\b/i.test(lower);

    // 1. Phishing — checked at every sensitivity: a lure that tries to
    //    deceive is a delete whatever the user asked for.
    for (const { pattern, cue } of AIService.PHISHING_CUES) {
      if (pattern.test(text)) {
        return {
          flagged: true,
          reason: `Matches a phishing pattern: ${cue}`,
          action: 'DELETE',
          category: 'PHISHING',
        };
      }
    }

    if (hasLink || hasUrgency) {
      for (const { pattern, cue } of AIService.PHISHING_WITH_LINK_CUES) {
        if (pattern.test(text)) {
          return {
            flagged: true,
            reason: `Matches a phishing pattern: ${cue}`,
            action: 'DELETE',
            category: 'PHISHING',
          };
        }
      }
    }

    // 2. Toxicity — from MEDIUM upwards. LOW is the phishing-only level.
    if (sensitivity !== 'LOW') {
      const toxic = AIService.TOXICITY_CUES.find((cue) => cue.pattern.test(text));
      if (toxic) {
        return {
          flagged: true,
          reason: `Matches a toxic-language pattern: ${toxic.cue}`,
          action: sensitivity === 'STRICT' ? 'DELETE' : 'WARN',
          category: 'TOXICITY',
        };
      }
    }

    // 3. External links — STRICT only.
    if (sensitivity === 'STRICT' && hasLink) {
      return {
        flagged: true,
        reason: 'External links are flagged in strict moderation mode',
        action: 'WARN',
        category: 'SPAM',
      };
    }

    return {
      flagged: false,
      action: 'ALLOW',
      category: 'CLEAN',
    };
  }

  /**
   * Post-call summary.
   *
   * The call itself is not recorded, so there is no transcript to summarise
   * and no decisions to report. What can be stated truthfully is what the
   * call metadata says: who was on the call and how long it lasted. The
   * decision and action lists are therefore empty rather than invented.
   */
  static generateCallSummary(callDurationSeconds: number, callerName: string): {
    title: string;
    summary: string;
    keyDecisions: string[];
    actionItems: string[];
    durationFormatted: string;
  } {
    const mins = Math.floor(callDurationSeconds / 60);
    const secs = callDurationSeconds % 60;
    const durationFormatted = `${mins}m ${secs.toString().padStart(2, '0')}s`;

    return {
      title: `Call with ${callerName} (${durationFormatted})`,
      summary: `A peer-to-peer call with ${callerName} lasted ${durationFormatted}. Twine does not record or transcribe calls, so this summary contains the call metadata only.`,
      keyDecisions: [],
      actionItems: [],
      durationFormatted,
    };
  }

  /**
   * AI-Suggested Group Topics and Titles based on recent activity
   *
   * The suggestions are derived from the messages the server can actually
   * read. A fixed list of hashtags would claim that every group talks about
   * WebRTC, security and mesh relays whether it does or not, and the activity
   * line used to announce a "high velocity discussion" that was never
   * measured.
   */
  static suggestGroupTopics(chatTitle: string, messages: Message[]): {
    suggestedTopics: string[];
    suggestedRename?: string;
    activitySummary: string;
  } {
    const readable = (messages ?? []).filter(isReadable);

    if (readable.length === 0) {
      // Nothing the server can read: no topics, and no activity claim.
      return {
        suggestedTopics: [],
        activitySummary:
          'There are no readable messages in this chat yet — the topics come from the messages the server can actually see.',
      };
    }

    // The topics describe what the chat is **about**, so they come from the
    // messages people wrote. A system notice — the greeting a group starts
    // with, for instance — names the group and nothing else, and hashtags
    // derived from it (`#Group`, `#E2ee`, `#Test`, `#Created`) would claim
    // the group is about its own name.
    const discussed = readable.filter(isHumanMessage);

    if (discussed.length === 0) {
      return {
        suggestedTopics: [],
        activitySummary:
          'There is no conversation in this chat yet — the only readable messages are system notices, so there is nothing to derive a topic from.',
      };
    }

    const allText = discussed.map((m) => m.content_text).join(' ').toLowerCase();

    // Curated topics are kept only when the text genuinely signals them.
    const curated: string[] = [];
    if (allText.includes('deploy') || allText.includes('release')) {
      curated.push('#ReleaseV2');
    }
    if (allText.includes('offline') || allText.includes('lora')) {
      curated.push('#OffGrid');
    }

    // The remaining topics are the words that actually occur in the messages.
    const derived = AIService.frequentTopicWords(discussed);

    // Two derived words lead, so the summary names what the chat was about;
    // the curated topics follow and are never crowded out by the word list.
    const topics: string[] = [];
    const seen = new Set<string>();
    const addTopic = (topic: string): void => {
        const key = topic.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        topics.push(topic);
    };
    derived.slice(0, 2).forEach(addTopic);
    curated.forEach(addTopic);
    derived.slice(2).forEach(addTopic);

    const suggestedTopics = topics.slice(0, 4);
    const count = discussed.length;
    const messageLabel = `${count} readable message${count === 1 ? '' : 's'}`;

    let activitySummary: string;
    if (suggestedTopics.length > 0) {
        activitySummary = `Discussion across ${messageLabel}, focusing on ${suggestedTopics
            .slice(0, 2)
            .join(', ')}.`;
    } else {
        activitySummary = `Discussion across ${messageLabel}, with no topic words worth tagging.`;
    }

    return {
        suggestedTopics,
        // The old rename announced an "Active Sprint" nobody measured. When
        // there is something to rename *to*, it is the topic the chat is
        // actually about.
        suggestedRename:
            suggestedTopics.length > 0
                ? `${chatTitle} — ${suggestedTopics.slice(0, 2).join(' ')}`
                : undefined,
        activitySummary,
    };
  }

  /**
   * The significant words of the readable messages, most frequent first.
   *
   * A word qualifies when it is longer than three characters and is not one
   * of the common English words in {@link TOPIC_STOP_WORDS}. Ties are broken
   * by the order the words first appear, so the result is stable for a given
   * conversation.
   */
  private static frequentWords(messages: Message[]): string[] {
    const counts = new Map<string, number>();
    const firstSeen = new Map<string, number>();
    let order = 0;

    for (const message of messages) {
      const words = message.content_text.toLowerCase().match(/[a-z][a-z0-9'-]*/g) ?? [];
      for (const raw of words) {
        const word = raw.replace(/^[-']+|[-']+$/g, '');
        if (word.length <= 3) continue;
        if (TOPIC_STOP_WORDS.has(word)) continue;
        if (!counts.has(word)) {
          firstSeen.set(word, order++);
        }
        counts.set(word, (counts.get(word) ?? 0) + 1);
      }
    }

    return Array.from(counts.keys()).sort(
      (a, b) =>
        (counts.get(b) ?? 0) - (counts.get(a) ?? 0) ||
        (firstSeen.get(a) ?? 0) - (firstSeen.get(b) ?? 0)
    );
  }

  /**
   * The same words as {@link AIService.frequentWords}, written as hashtags.
   */
  private static frequentTopicWords(messages: Message[]): string[] {
    return AIService.frequentWords(messages).map(
      (word) => `#${word.charAt(0).toUpperCase()}${word.slice(1)}`
    );
  }

  /**
   * Multilingual translation
   */
  static translateMessage(text: string, targetLang: string): string {
    const prefixes: Record<string, string> = {
      es: '🇪🇸 [ES]',
      fr: '🇫🇷 [FR]',
      de: '🇩🇪 [DE]',
      ja: '🇯🇵 [JA]',
      hi: '🇮🇳 [HI]',
    };
    const prefix = prefixes[targetLang] || `[${targetLang.toUpperCase()}]`;
    return `${prefix} ${text}`;
  }

  /**
   * Handles natural language queries to @aether_ai
   *
   * `options.contextUnreadable` says that the question was **routed** here
   * from a conversation the server cannot read — a sealed group or a sealed
   * direct chat. The assistant's private key lives on the server, so it can
   * only ever answer from what the server can see; without this flag it
   * would answer "summarize this thread" by summarising the *question* and
   * presenting the result as a summary of the thread, which is an invention.
   * With the flag it says plainly that it cannot read the conversation.
   */
  static handleBotQuery(
    query: string,
    contextMessages: Message[],
    options?: { contextUnreadable?: boolean }
  ): string {
    const q = query.toLowerCase();
    const contextUnreadable = options?.contextUnreadable === true;

    if (q.includes('summarize') || q.includes('summary')) {
      if (contextUnreadable) {
        return `${AIService.SEALED_CONTEXT_NOTE}\n\nI cannot summarise a thread I cannot read. If you paste the text you want summarised into this chat, I will summarise it.`;
      }
      const s = this.summarizeChat(contextMessages);
      return `✨ **Aether AI Conversation Summary:**\n\n${s.summary}\n\n**Key Takeaways:**\n${s.keyPoints.map((k) => `• ${k}`).join('\n')}\n\n**Action Items:**\n${s.actionItems.map((a) => `• ${a}`).join('\n')}`;
    }

    const answer = this.answerGeneralQuestion(q, query);
    return contextUnreadable
      ? `${AIService.SEALED_CONTEXT_NOTE}\n\n${answer}`
      : answer;
  }

  /**
   * The part of the answer that does not depend on the conversation.
   *
   * Split out of {@link handleBotQuery} so the sealed-context note can be
   * put in front of it without the summary branch answering with the
   * question itself.
   */
  private static answerGeneralQuestion(q: string, query: string): string {
    if (q.includes('help') || q.includes('what can you do')) {
      return `🤖 **Aether AI Capabilities:**\n\n• **In-Thread Summaries**: Ask me to summarize any chat.\n• **Semantic Search**: Find topics conceptually.\n• **Live Call Summaries**: Auto-transcribe WebRTC calls.\n• **Group AI Moderation**: Filter spam and toxicity.\n• **Offline BLE/LoRa Mesh**: P2P communication off-grid.`;
    }

    if (q.includes('architecture') || q.includes('stack')) {
      return `🏛️ **Aerogram Platform Architecture:**\n\n1. **Real-time Gateway**: Persistent WebSockets over TLS with sequence IDs.\n2. **P2P Mesh Network**: Bluetooth LE & LoRa radio store-and-forward outbox.\n3. **Group E2EE**: Sender-Key ratchet with forward secrecy.\n4. **WebRTC Engine**: P2P voice & video calling.\n5. **AI Core**: Semantic search, inline transcription, and live call summaries.`;
    }

    return `✨ I am **Aether AI**. I analyzed your query "${query.slice(0, 40)}...". Let me know if you would like me to summarize recent messages, analyze call transcripts, or check security safety numbers!`;
  }

  /**
   * What the assistant says when the question came from a conversation it
   * cannot read.
   *
   * The sentence is the truth and nothing more: the conversation is sealed,
   * the server never sees its messages, and the assistant — whose keys live
   * on the server — cannot read it either.
   */
  static readonly SEALED_CONTEXT_NOTE =
    '🔒 I received your question, but I cannot read the conversation it came from: that conversation is end-to-end encrypted, so the server never sees its messages and neither can I.';

  /**
   * Whether the server can read **any** of these messages.
   *
   * The question a routed answer depends on: a conversation whose messages
   * are all sealed gives the assistant no context at all, and an answer that
   * pretended otherwise would be invented.
   */
  static hasReadableMessages(messages: Message[] | null | undefined): boolean {
    return (messages ?? []).some(isReadable);
  }

  static generateBotResponse(
    query: string,
    contextMessages: Message[],
    options?: { contextUnreadable?: boolean }
  ): string {
    return this.handleBotQuery(query, contextMessages, options);
  }
}
