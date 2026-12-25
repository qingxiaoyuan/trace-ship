import { useQuery } from '@tanstack/react-query';
import { accountApi } from '@/api/account';

export function useAllUsers(enabled: boolean) {
  return useQuery({
    queryKey: ['account-users', 'all'],
    queryFn: () => accountApi.getAllUsers(),
    enabled,
    staleTime: 60_000,
  });
}
