import React from "react";
import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Analytics } from "@vercel/analytics/next";
import { Toaster as SonnerToaster } from "sonner";
import ClientWalletProvider from "@/components/ClientWalletProvider";
import KeyboardShortcutsProvider from "@/components/KeyboardShortcutsProvider";
import KeyboardShortcutsHelp from "@/components/KeyboardShortcutsHelp";

import { Toaster as UiToaster } from "@/components/ui/sonner";
import "./globals.css";

const geistSans = Geist({
	subsets: ["latin"],
	variable: '--font-geist-sans',
});
const geistMono = Geist_Mono({
	subsets: ["latin"],
	variable: '--font-geist-mono',
});

export const metadata: Metadata = {
	title: "Codely",
	description:
		"Save, organize, and share your code snippets with Codely. A modern platform for developers.",
	generator: "v0.app",
	icons: {
		icon: [
			{
				url: "/icon-light-32x32.png",
				media: "(prefers-color-scheme: light)",
			},
			{ url: "/icon-dark-32x32.png", media: "(prefers-color-scheme: dark)" },
			{ url: "/icon.svg", type: "image/svg+xml" },
		],
		apple: "/apple-icon.png",
	},
};

export default function RootLayout({
	children,
}: Readonly<{ children: React.ReactNode }>) {
	return (
		<html lang='en' suppressHydrationWarning>
			<body className={`${geistSans.variable} ${geistMono.variable} font-sans antialiased`}>
				<a className="skip-link" href="#main-content">
					Skip to main content
				</a>
				<ClientWalletProvider>
					{children}
					<KeyboardShortcutsProvider />
					<KeyboardShortcutsHelp />
				</ClientWalletProvider>
				<SonnerToaster position="top-right" richColors />
				<Analytics />
				<UiToaster expand closeButton />
			</body>
		</html>
	);
}
