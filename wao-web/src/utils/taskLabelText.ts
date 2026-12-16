export function splitTaskTags(value: string) {
  return [...new Set(value.split(/[,，]/).map(tag => tag.trim()).filter(Boolean))]
}

export function labelProblem(tags: string[]) {
  if (tags.length > 20) return '每项任务最多添加 20 个标签'
  if (tags.some(tag => tag.length > 40)) return '每个标签最多 40 个字'
  if (tags.some(tag => /[,，\u0000-\u001f\u007f-\u009f]/.test(tag))) return '标签不能包含逗号或控制字符'
  return ''
}
