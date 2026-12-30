type CourseProjection = {course_session?: {number:string;session:number;total:number}};
export function CourseLabel({item}:{item:CourseProjection}) {
  const s=item.course_session;
  if (!s) return null;
  return <small className="block text-[var(--ds-text-muted)]">جلسه {s.session} از {s.total} · دوره {s.number}</small>;
}
