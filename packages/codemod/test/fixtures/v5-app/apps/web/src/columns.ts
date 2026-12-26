import { assignee } from "./columns/assignee";
import { created } from "./columns/created";
import { done } from "./columns/done";
import { due } from "./columns/due";
import { estimate } from "./columns/estimate";
import { id } from "./columns/id";
import { labels } from "./columns/labels";
import { messages } from "./columns/messages";
import { project } from "./columns/project";
import { title } from "./columns/title";
import { updated } from "./columns/updated";

/** The columns of the board, as they stand from left to right. */
export const columns = [
  ...[id, title, done, assignee, due, labels],
  ...[project, estimate, messages, created, updated],
];
