// Course, source and material channels (CONTRACT-11). SHELL-10 replaces these with the service;
// until then every call is refused, so the renderer never gets made-up data.
import { IpcError, type InvokeHandlers } from './ipc.js';

type CourseChannel = Extract<keyof InvokeHandlers, `${'course' | 'source' | 'material'}:${string}`>;

export function unimplementedCourseHandlers(): Pick<InvokeHandlers, CourseChannel> {
  const refuse = (): never => {
    throw new IpcError('not_implemented', 'courses and sources are not implemented yet');
  };
  return {
    'course:list': refuse,
    'course:create': refuse,
    'course:update': refuse,
    'course:archive': refuse,
    'source:pick': refuse,
    'source:add': refuse,
    'source:update': refuse,
    'source:remove': refuse,
    'source:sync': refuse,
    'material:list': refuse,
    'material:update': refuse,
  };
}
