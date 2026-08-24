import { pool } from '../../db/pool';
import { Errors } from '../../http/errors';
import * as taskRepo from '../tasks/repository';
import * as repo from './repository';

export async function createUser(data: { name: string; lastName: string; email: string }) {
  try {
    const user = await repo.insertUser(pool, data);
    return toUserDto(user);
  } catch (err) {
    if (isUniqueViolation(err)) throw Errors.emailAlreadyExists();
    throw err;
  }
}

export async function getUsersWithPendingTasks() {
  const users = await repo.listUsers(pool);
  return Promise.all(
    users.map(async (user) => {
      const pending = await taskRepo.findPendingTasksByUser(pool, user.id);
      return {
        ...toUserDto(user),
        pendingTasks: pending.map((t) => ({ id: t.id, title: t.title, status: t.status })),
      };
    }),
  );
}

export async function getUserTasks(userId: number) {
  const user = await repo.findUserById(pool, userId);
  if (!user) throw Errors.userNotFound();

  const tasks = await taskRepo.findTasksByUser(pool, userId);
  return tasks.map((t) => ({
    id: t.id,
    title: t.title,
    status: t.status,
    completedByUser: t.is_completed,
    completedAt: t.completed_at,
  }));
}

function toUserDto(user: repo.UserRow) {
  return {
    id: user.id,
    name: user.name,
    lastName: user.last_name,
    email: user.email,
    createdAt: user.created_at,
  };
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}
