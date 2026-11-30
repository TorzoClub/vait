// Executor 默认并发上限
export const D_EXECUTOR_CAPACITY = 1

// Conveyor 默认并发上限
export const D_CONVEYOR_CAPACITY = 1

// Conveyor 默认 waiting 队列上限
export const D_CONVEYOR_BACKLOGS_LIMIT = Infinity

// retireOne / retireOneIgnoreProcessing / cleanupConveyor 的默认 cause
export const D_CONVEYOR_RETIRE_CAUSE = 'default' as const
