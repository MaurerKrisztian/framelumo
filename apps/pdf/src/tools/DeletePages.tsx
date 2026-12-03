import type { PageInfo } from '../pages';
import { SinglePagesTool } from './pages';

export default function DeletePages({ page }: { page: PageInfo }) {
  return <SinglePagesTool page={page} mode="delete" />;
}
