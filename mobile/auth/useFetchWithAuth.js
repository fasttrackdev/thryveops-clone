import { useTokenHandler } from "../utils/useTokenHandler"; // Import your token handler

export const useFetchWithAuth = () => {
  const { getToken } = useTokenHandler(); // Custom hook to get token

  const fetchWithAuth = async (url, options = {}) => {
    try {
      // Retrieve the token using the getToken utility function
      const token = await getToken();

      if (!token) {
        throw new Error("Auth0 access token retrieval failed.");
      }

      // Merge auth header with existing headers
      const headers = new Headers(options.headers || {});
      headers.set("Authorization", `Bearer ${token}`);

      // Perform the fetch request with the provided options and auth headers
      return fetch(url, {
        ...options,
        headers,
      });
    } catch (error) {
      console.error("Error in fetchWithAuth:", error);
      throw error; // Propagate the error for further handling
    }
  };

  return { fetchWithAuth };
};
