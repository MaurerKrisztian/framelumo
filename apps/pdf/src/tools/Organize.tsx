import type { PageInfo } from '../pages';
import { OrganizeTool } from './pages';

export default function Organize({ page }: { page: PageInfo }) {
  return <OrganizeTool page={page} />;
}
