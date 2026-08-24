import type { FastifyInstance } from 'fastify';
import { idempotencyPreHandler } from '../../http/idempotency';
import { parseIdParam } from '../../http/params';
import { createUserSchema } from './schemas';
import * as service from './service';

export async function userRoutes(app: FastifyInstance): Promise<void> {
  app.post('/users', { preHandler: idempotencyPreHandler }, async (req, reply) => {
    const body = createUserSchema.parse(req.body);
    const user = await service.createUser(body);
    return reply.status(201).send(user);
  });

  app.get('/users', async (_req, reply) => {
    const users = await service.getUsersWithPendingTasks();
    return reply.status(200).send(users);
  });

  app.get('/users/:idUser/tasks', async (req, reply) => {
    const idUser = parseIdParam(req.params, 'idUser');
    const tasks = await service.getUserTasks(idUser);
    return reply.status(200).send(tasks);
  });
}
