import { useAuth0 } from "@auth0/auth0-react"; // Import Auth0 React SDK
import { useRouter } from "next/router"; // Assuming you're using Next.js

export const useTokenHandler = () => {
  const { getAccessTokenSilently, logout } = useAuth0();
  const router = useRouter();

  const getToken = async () => {
    try {
      // Attempt to fetch the token silently
      const token = await getAccessTokenSilently({
        audience: process.env.NEXT_PUBLIC_AUTH0_AUDIENCE, // Ensure you have your audience set correctly
      });

      return token;
    } catch (error) {
      // If the token is expired or any other error occurs, force logout
      const errorsList = [
        "login_required",
        "consent_required",
        "expired_token",
        "interaction_required",
        "invalid_grant",
      ];

      if (errorsList.includes(error.error)) {
        logout({ returnTo: window.location.origin }); // Logout if error requires it
      } else {
        console.log("Network, server, or other kind of error occurred while getting access token.");
      }
      throw error; // Propagate the error
    }
  };

  return { getToken };
};
