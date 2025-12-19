import { NextRequest, NextResponse } from "next/server";

// ----------------------------------------------------------------------
// 1. Exponential Backoff Helper for Reliable API Calls
// ----------------------------------------------------------------------

// Function to handle API calls with retries and increasing delay
async function retryWithExponentialBackoff(
  fetcher: () => Promise<Response>,
  maxRetries = 3
): Promise<Response> {
  let lastError: Error | null = null;
  for (let i = 0; i < maxRetries; i++) {
    try {
      const response = await fetcher();
      if (response.status === 429 || response.status >= 500) {
        // Handle Rate Limit (429) and Server Errors (>= 500) by retrying
        throw new Error(`API call failed with status ${response.status}`);
      }
      return response; // Success!
    } catch (e) {
      lastError = e as Error;
      if (i < maxRetries - 1) {
        const delay = Math.pow(2, i) * 1000 + Math.random() * 1000; // 2s, 4s, 8s...
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }
  throw lastError; // If all retries fail, throw the last error
}

// ----------------------------------------------------------------------
// 2. Main API Handler
// ----------------------------------------------------------------------

export async function POST(request: NextRequest) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      {
        success: false,
        error: "GEMINI_API_KEY is not configured on the server.",
      },
      { status: 500 }
    );
  }

  const { prompt, systemInstruction } = await request.json();

  if (!prompt) {
    return NextResponse.json(
      { success: false, error: "Prompt is required." },
      { status: 400 }
    );
  }

  const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-09-2025:generateContent?key=${apiKey}`;

  const payload: any = {
    contents: [{ parts: [{ text: prompt }] }],
    // Highly recommended: Enable Google Search for grounded, factual responses
    tools: [{ google_search: {} }],
  };

  if (systemInstruction) {
    payload.systemInstruction = {
      parts: [{ text: systemInstruction }],
    };
  }

  try {
    const fetcher = () =>
      fetch(apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

    const response = await retryWithExponentialBackoff(fetcher, 3);
    const result = await response.json();

    const candidate = result.candidates?.[0];

    // Check for blocking content/safety filters
    if (candidate?.finishReason === "SAFETY") {
      return NextResponse.json(
        { success: false, error: "Content was blocked by safety settings." },
        { status: 403 }
      );
    }

    if (candidate && candidate.content?.parts?.[0]?.text) {
      const text = candidate.content.parts[0].text;

      // Extract grounding sources (citations)
      let sources = [];
      const groundingMetadata = candidate.groundingMetadata;
      if (groundingMetadata && groundingMetadata.groundingAttributions) {
        sources = groundingMetadata.groundingAttributions
          .map((attribution) => ({
            uri: attribution.web?.uri,
            title: attribution.web?.title,
          }))
          .filter((source) => source.uri && source.title);
      }

      return NextResponse.json({
        success: true,
        text,
        sources,
      });
    } else {
      console.error("Gemini API Response Error:", result);
      return NextResponse.json(
        {
          success: false,
          error:
            "Failed to generate content: Unexpected API response structure.",
        },
        { status: 500 }
      );
    }
  } catch (error: any) {
    console.error("External Gemini API error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error.message || "Failed to communicate with the AI service.",
      },
      { status: 500 }
    );
  }
}
