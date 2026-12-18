import instructions from 'virtual:nau-instructions';
import { createChatHandler } from './chat-handler.ts';

export default { fetch: createChatHandler(instructions) };
