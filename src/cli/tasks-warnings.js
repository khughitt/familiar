// What `tasks` reported while projects were resolved, each warning once, on stderr.
export function reportTasksWarnings(warnings) {
  for (const warning of new Set(warnings)) process.stderr.write(`familiar: tasks: ${warning}\n`);
}
