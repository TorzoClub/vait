// Executor 默认并发上限
/**
 * Executor 默认并发上限。
 *
 * @stability internal
 */
export const D_EXECUTOR_CAPACITY = 1

// Conveyor 默认并发上限
/**
 * Conveyor 默认并发上限。
 *
 * @stability internal
 */
export const D_CONVEYOR_CAPACITY = 1

// Conveyor 默认 waiting 队列上限
/**
 * Conveyor 默认 waiting 队列上限。
 *
 * @stability internal
 */
export const D_CONVEYOR_BACKLOGS_LIMIT = Infinity

// retireOne / retireOneIgnoreProcessing / cleanupConveyor 的默认 cause
/**
 * retire 相关 API 的默认 cause。
 *
 * @stability internal
 */
export const D_CONVEYOR_RETIRE_CAUSE = 'default' as const
