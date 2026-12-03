import type { PageInfo } from '../pages';
import { SinglePagesTool } from './pages';

export default function Rotate({ page }: { page: PageInfo }) {
  return <SinglePagesTool page={page} mode="rotate" />;
}
