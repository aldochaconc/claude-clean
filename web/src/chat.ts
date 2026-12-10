// Chat: a Claude Code session. The list is read from its transcript; a message
// is typed into its herdr pane after a line naming the referenced node, as if
// typed in the terminal.

import type {
  AgentStatus,
  ChatItem,
  ChatPage,
  ChatRef,
} from '../../server/src/model.ts';

import { ApiFailure, failureText, getJson, postJson } from './api.ts';
import { markdown } from './markdown.ts';
import { activeTab, isPanelOpen } from './panel.ts';
import { byId, cssColor, state } from './state.ts';
import { STATUS_LABEL, TEXT } from './strings.ts';
import { crumbsOf, type ViewNode } from './view-tree.ts';

const REFERENCE_PREFIX = '[ref] ';
const POLL_INTERVAL_MS = 1000;
const NEAR_BOTTOM_PX = 80;
const MAX_INPUT_HEIGHT_PX = 160;
const TOOL_NAMES_SHOWN = 4;

const chat = {
  nextOffset: -1,
  pendingBubbles: [] as HTMLElement[],
  polling: false,
  reference: null as null | ViewNode,
  serverGone: false,
  unread: 0,
};

const messageInput = () => byId<HTMLTextAreaElement>('message-input');
const sendButton = () => byId<HTMLButtonElement>('send-message');
const isChatVisible = () => isPanelOpen() && activeTab() === 'chat';

export function onChatShown(): void {
  chat.unread = 0;
  updateUnreadBadges();
  if (state.selected) setReference(state.selected);
}

/**
 * With the chat in view, a clicked node becomes the reference of the next
 * message.
 */
export function referenceInChat(viewNode: ViewNode): void {
  if (!isChatVisible()) return;
  setReference(viewNode);
  messageInput().focus({ preventScroll: true });
}

export function setReference(viewNode: null | ViewNode): void {
  chat.reference = viewNode;
  byId('reference').hidden = !viewNode;
  if (!viewNode) return;
  byId('reference-dot').style.background = cssColor(viewNode.status);
  const crumbs = crumbsOf(viewNode);
  byId('reference-text').textContent = crumbs;
  byId('reference').title =
    crumbs + (viewNode.file ? `\n${viewNode.file.path}` : '');
}

function updateUnreadBadges(): void {
  for (const id of ['unread-tab', 'unread-closed']) {
    byId(id).hidden = !chat.unread;
    byId(id).textContent = String(chat.unread);
  }
}

const timeOf = (item: ChatItem) =>
  item.timestamp ? new Date(item.timestamp).toLocaleString() : '';

export function initChat(): void {
  messageInput().oninput = fitInputHeight;
  sendButton().onclick = () => void send();
  messageInput().onkeydown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void send();
    } else if (event.key === 'Escape') messageInput().blur();
  };
  byId('reference-remove').onclick = () => {
    setReference(null);
    messageInput().focus();
  };
  setInterval(() => void poll(), POLL_INTERVAL_MS);
  void poll();
}

function addItems(items: ChatItem[], isFirstPage: boolean): void {
  const messages = byId('messages');
  const nearBottom =
    isFirstPage ||
    messages.scrollHeight - messages.scrollTop - messages.clientHeight <
      NEAR_BOTTOM_PX;
  for (const item of items) {
    renderItem(item);
    const fromClaude = item.kind === 'claude' || item.kind === 'ask';
    if (!isFirstPage && fromClaude && !isChatVisible()) chat.unread++;
  }
  updateUnreadBadges();
  if (nearBottom) messages.scrollTop = messages.scrollHeight;
}

function appendToolCall(item: Extract<ChatItem, { kind: 'tool' }>): void {
  const messages = byId('messages');
  const last = messages.lastElementChild as HTMLElement | null;
  let group = last?.classList.contains('tool-calls') ? last : null;
  if (!group) {
    const newGroup = document.createElement('div');
    newGroup.className = 'tool-calls';
    const toggle = document.createElement('button');
    const list = document.createElement('ol');
    list.hidden = true;
    toggle.onclick = () => {
      list.hidden = !list.hidden;
      summarizeToolCalls(newGroup);
    };
    newGroup.append(toggle, list);
    messages.append(newGroup);
    group = newGroup;
  }
  const call = document.createElement('li');
  call.dataset.name = item.name;
  call.textContent = item.name + (item.text ? ` · ${item.text}` : '');
  call.title = timeOf(item);
  group.lastElementChild!.append(call);
  summarizeToolCalls(group);
}

function bannerText(status: AgentStatus | null): string {
  const { pane, transcript } = state.meta.chat;
  if (!pane) return TEXT.noPane;
  if (!transcript) return TEXT.noTranscript;
  if (status === 'blocked') return TEXT.blockedAgent;
  if (status === null) return TEXT.herdrSilent(pane);
  return '';
}

function fitInputHeight(): void {
  const input = messageInput();
  input.style.height = 'auto';
  input.style.height = `${Math.min(MAX_INPUT_HEIGHT_PX, input.scrollHeight)}px`;
}

function itemElement(item: Exclude<ChatItem, { kind: 'tool' }>): HTMLElement {
  switch (item.kind) {
    case 'answer': {
      const answers = item.text
        .replace(
          /^(The user answered|User has answered your questions):?\s*/,
          '',
        )
        .replace(
          /\s*(Read the answers carefully|You can now continue)[\s\S]*$/,
          '',
        );
      return userBubble(`${TEXT.answers} · ${answers}`, 'user answer');
    }
    case 'ask':
      return questionBubble(item);
    case 'claude': {
      const bubble = document.createElement('div');
      bubble.className = 'message claude';
      bubble.innerHTML = markdown(item.text);
      return bubble;
    }
    case 'divider': {
      const divider = document.createElement('div');
      divider.className = 'divider';
      divider.textContent =
        item.event === 'compacted' ? TEXT.compacted : TEXT.interrupted;
      return divider;
    }
    case 'peer': {
      const bubble = document.createElement('div');
      bubble.className = 'message peer';
      const sender = document.createElement('b');
      sender.textContent = `${item.from ?? TEXT.anotherSession}: `;
      bubble.append(sender, item.text);
      return bubble;
    }
    case 'user':
      chat.pendingBubbles.shift()?.remove();
      return userBubble(item.text, 'user');
  }
}

async function poll(): Promise<void> {
  if (chat.polling || chat.serverGone) return;
  chat.polling = true;
  try {
    const page = await getJson<ChatPage>(`/api/chat?from=${chat.nextOffset}`);
    const isFirstPage = chat.nextOffset < 0;
    chat.nextOffset = page.next;
    showAgentStatus(page.status);
    if (page.items.length || isFirstPage) addItems(page.items, isFirstPage);
  } catch (error) {
    // a new server start has a new token: this page can no longer talk to it
    if (error instanceof ApiFailure && error.status === 403) {
      chat.serverGone = true;
      sendButton().disabled = true;
      byId('chat-banner').hidden = false;
      byId('chat-banner').textContent = TEXT.restarted;
    }
  } finally {
    chat.polling = false;
  }
}

function questionBubble(item: Extract<ChatItem, { kind: 'ask' }>): HTMLElement {
  const bubble = document.createElement('div');
  bubble.className = 'message claude ask';
  for (const { options, question } of item.questions) {
    const questionElement = document.createElement('div');
    questionElement.className = 'question';
    questionElement.textContent = question;
    const optionList = document.createElement('div');
    optionList.className = 'options';
    for (const option of options) {
      const optionElement = document.createElement('span');
      optionElement.textContent = option;
      optionList.append(optionElement);
    }
    bubble.append(questionElement, optionList);
  }
  const footnote = document.createElement('div');
  footnote.className = 'footnote';
  footnote.textContent = TEXT.answerInTerminal;
  bubble.append(footnote);
  return bubble;
}

function renderItem(item: ChatItem): void {
  if (item.kind === 'tool') return appendToolCall(item);
  const element = itemElement(item);
  element.title = timeOf(item);
  byId('messages').append(element);
}

async function send(): Promise<void> {
  const input = messageInput();
  const text = input.value.trim();
  if (!text || sendButton().disabled) return;
  const referenced = chat.reference;
  const ref: ChatRef | null = referenced
    ? {
        crumbs: crumbsOf(referenced),
        declaringText: referenced.file?.declaringText ?? '',
        file: referenced.file?.path ?? '',
        status: STATUS_LABEL[referenced.status],
      }
    : null;
  const bubble = userBubble(
    (ref ? `${REFERENCE_PREFIX}${ref.crumbs}\n` : '') + text,
    'user pending',
  );
  byId('messages').append(bubble);
  byId('messages').scrollTop = byId('messages').scrollHeight;
  chat.pendingBubbles.push(bubble);
  input.value = '';
  fitInputHeight();
  setReference(null);
  byId('send-error').hidden = true;
  try {
    await postJson('/api/chat', { ref, text });
  } catch (error) {
    bubble.remove();
    chat.pendingBubbles.splice(chat.pendingBubbles.indexOf(bubble), 1);
    input.value = text;
    fitInputHeight();
    if (referenced) setReference(referenced);
    byId('send-error').hidden = false;
    byId('send-error').textContent = TEXT.notSent(failureText(error));
  }
}

function showAgentStatus(status: AgentStatus | null): void {
  byId('typing').hidden = status !== 'working';
  const banner = bannerText(status);
  byId('chat-banner').hidden = !banner;
  byId('chat-banner').textContent = banner;
  sendButton().disabled = !state.meta.chat.pane || status === 'blocked';
}

function summarizeToolCalls(group: HTMLElement): void {
  const list = group.lastElementChild as HTMLOListElement;
  const calls = [...list.children] as HTMLElement[];
  const names = [...new Set(calls.map((call) => call.dataset.name ?? ''))];
  const shownNames =
    names.slice(0, TOOL_NAMES_SHOWN).join(', ') +
    (names.length > TOOL_NAMES_SHOWN ? '…' : '');
  (group.firstElementChild as HTMLElement).textContent =
    `${list.hidden ? '▸' : '▾'} ${TEXT.actions(calls.length)} · ${shownNames}`;
}

function userBubble(text: string, className: string): HTMLElement {
  const bubble = document.createElement('div');
  bubble.className = `message ${className}`;
  let body = text;
  if (text.startsWith(REFERENCE_PREFIX)) {
    const lineEnd = text.indexOf('\n');
    const reference = document.createElement('span');
    reference.className = 'message-reference';
    const firstLine = lineEnd < 0 ? text : text.slice(0, lineEnd);
    reference.textContent = `⌖ ${firstLine.slice(REFERENCE_PREFIX.length)}`;
    bubble.append(reference);
    body = lineEnd < 0 ? '' : text.slice(lineEnd + 1);
  }
  bubble.append(body);
  return bubble;
}
