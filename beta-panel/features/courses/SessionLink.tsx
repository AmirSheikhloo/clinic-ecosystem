"use client";
import {useSession} from "@/components/session/SessionProvider";
import {P} from "@/lib/permissions";

export function SessionLink({session}:{session:{appointment_id?:string;status:string}}){
  const {can}=useSession();
  if(!session.appointment_id||session.status!=="BOOKED"||!can(P.appointmentsDetails))return null;
  return <a className="ds-btn ds-btn-subtle ds-btn-sm" target="_blank" rel="noopener"
    href={"/appointments?view=list&from=desk&open="+encodeURIComponent(session.appointment_id)}>مشاهده نوبت</a>;
}
