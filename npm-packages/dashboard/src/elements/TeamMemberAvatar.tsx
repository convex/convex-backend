import { Avatar } from "./Avatar";

export function TeamMemberAvatar({
  memberId,
  name,
}: {
  memberId: number | null;
  name: string;
}) {
  if (memberId === null) {
    return <Avatar isSystem />;
  }
  return <Avatar name={name} hashKey={memberId.toString()} />;
}
