// Course, source and material channels (CONTRACT-11) on the course service (SHELL-10). A refusal
// reaches the renderer as `[code]` with a `CourseErrorCode`.
import {
  CourseError,
  LibraryUnavailableError,
  type CourseService,
} from './courses/course-service.js';
import { ConfigError } from './config-store.js';
import { IpcError, type InvokeHandlers } from './ipc.js';

type CourseChannel = Extract<keyof InvokeHandlers, `${'course' | 'source' | 'material'}:${string}`>;

export type CourseHandlers = Pick<InvokeHandlers, CourseChannel>;

function toIpc(error: unknown): unknown {
  if (error instanceof CourseError) return new IpcError(error.code, 'the call was refused');
  if (error instanceof LibraryUnavailableError) return new IpcError('config_error', error.message);
  if (error instanceof ConfigError) {
    const code = error.code === 'invalid_patch' ? 'invalid_request' : 'config_error';
    return new IpcError(code, error.message);
  }
  return error;
}

async function guard<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw toIpc(error);
  }
}

export function createCourseHandlers(
  service: CourseService,
  hasLesson: (courseId: string) => boolean,
): CourseHandlers {
  return {
    'course:list': () => guard(() => ({ courses: service.list() })),
    'course:create': (request) => guard(() => ({ course: service.create(request) })),
    'course:update': (request) => guard(() => ({ course: service.update(request) })),
    'course:archive': (request) => guard(() => ({ course: service.archive(request) })),
    'course:delete': (request) => {
      if (hasLesson(request.courseId)) {
        throw new IpcError('lesson_active', 'a lesson of the course is active');
      }
      // SHELL-16 deletes the data and the files; until then nothing is touched.
      throw new IpcError('not_implemented', 'deleting a course is not implemented yet');
    },
    'source:pick': (request) => guard(async () => ({ grants: await service.pick(request.kind) })),
    'source:add': (request) =>
      guard(() => ({ course: service.addSource(request.courseId, request.source) })),
    'source:update': (request) => guard(() => ({ course: service.updateSource(request) })),
    'source:remove': (request) =>
      guard(async () => ({ course: await service.removeSource(request) })),
    'source:sync': (request) => guard(() => service.sync(request)),
    'material:list': (request) => guard(() => ({ materials: service.materials(request.courseId) })),
    'material:update': (request) => guard(() => ({ material: service.updateMaterial(request) })),
  };
}
