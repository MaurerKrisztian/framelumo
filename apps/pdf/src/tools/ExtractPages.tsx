import type { PageInfo } from '../pages';
import { SinglePagesTool } from './pages';

export default function ExtractPages({ page }: { page: PageInfo }) {
  return <SinglePagesTool page={page} mode="extract" />;
}
