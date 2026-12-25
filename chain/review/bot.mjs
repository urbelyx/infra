// Сценарии ревью в боте: тесты bot, сеть и MAX в них подставные.
import { BOT } from './scenarios-ui.mjs';
import { playVitest } from './vitest.mjs';

export const scenarios = BOT;
export const play = () => playVitest('bot', scenarios);
