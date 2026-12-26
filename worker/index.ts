import { handle, type Env } from './handler';

export { RoomDO } from './room';

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handle(request, env);
  },
} satisfies ExportedHandler<Env>;
