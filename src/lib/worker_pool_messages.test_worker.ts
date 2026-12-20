// worker_pool.test.ts から使うテスト用のワーカー。途中でメッセージを送る
import { withPort } from './worker_pool.js';

export type MessagesTask = {
  id: number;
  count: number;
  /** 指定すると、メッセージを送ったあとに例外を投げる */
  fail?: boolean;
};

export default withPort<MessagesTask, number, string>((task, send) => {
  for (let i = 0; i < task.count; i++) {
    send(`${task.id}-${i}`);
  }
  if (task.fail) {
    return Promise.reject(new Error(`task ${task.id} failed`));
  }
  return Promise.resolve(task.id);
});
