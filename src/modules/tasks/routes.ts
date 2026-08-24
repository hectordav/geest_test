import type { FastifyInstance } from 'fastify';
import { idempotencyPreHandler } from '../../http/idempotency';
import { parseIdParam } from '../../http/params';
import { assignTaskSchema, completeTaskSchema, createTaskSchema, listTasksQuerySchema } from './schemas';
import * as service from './service';

export async function taskRoutes(app: FastifyInstance): Promise<void> {
  app.post('/tasks', { preHandler: idempotencyPreHandler }, async (req, reply) => {
    const body = createTaskSchema.parse(req.body);
    const task = await service.createTask(body);
    return reply.status(201).send(task);
  });

  app.get('/tasks', async (req, reply) => {
    const query = listTasksQuerySchema.parse(req.query);
    const tasks = await service.getTasks(query.status);
    return reply.status(200).send(tasks);
  });

  app.get('/tasks/:idTask', async (req, reply) => {
    const idTask = parseIdParam(req.params, 'idTask');
    const task = await service.getTaskDetail(idTask);
    return reply.status(200).send(task);
  });

  app.post('/tasks/:idTask/assign', { preHandler: idempotencyPreHandler }, async (req, reply) => {
    const idTask = parseIdParam(req.params, 'idTask');
    const body = assignTaskSchema.parse(req.body);
    const result = await service.assignUsers(idTask, body.userIds);
    return reply.status(200).send(result);
  });

  app.post('/tasks/:idTask/complete', { preHandler: idempotencyPreHandler }, async (req, reply) => {
    const idTask = parseIdParam(req.params, 'idTask');
    const body = completeTaskSchema.parse(req.body);
    const result = await service.completeAssignment(idTask, body.userId);
    return reply.status(200).send(result);
  });

  app.get('/tasks/:idTask/notifications', async (req, reply) => {
    const idTask = parseIdParam(req.params, 'idTask');
    const result = await service.getNotificationAttempts(idTask);
    return reply.status(200).send(result);
  });
}
