import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import './styles.css';
import { router } from './router';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MantineProvider theme={{
      fontFamily: '"Segoe UI", system-ui, sans-serif',
      primaryColor: 'teal',
      primaryShade: 8,
      defaultRadius: 'md',
      headings: { sizes: { h1: { fontSize: '1.75rem', lineHeight: '1.2' }, h2: { fontSize: '1.35rem' }, h3: { fontSize: '1.05rem' }, h4: { fontSize: '0.95rem' } } },
      components: {
        Card: { defaultProps: { radius: 'md', padding: 'lg' } },
        Button: { defaultProps: { radius: 'md' } },
        Input: { defaultProps: { radius: 'md' } },
        Select: { defaultProps: { radius: 'md' } },
        Alert: { defaultProps: { radius: 'md' } },
        Table: { defaultProps: { verticalSpacing: 'sm', horizontalSpacing: 'sm' } },
        Badge: { defaultProps: { variant: 'light', radius: 'sm' } },
      },
    }}>
      <Notifications position="top-right" />
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>
  </StrictMode>,
);
