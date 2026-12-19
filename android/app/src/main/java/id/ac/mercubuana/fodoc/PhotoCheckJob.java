package id.ac.mercubuana.fodoc;

import android.app.job.JobParameters;
import android.app.job.JobService;

/** Background check for new photos, about once a minute; see PhotoNotifier. */
public final class PhotoCheckJob extends JobService {
    private volatile Thread worker;

    @Override public boolean onStartJob(JobParameters params) {
        worker = new Thread(() -> {
            try {
                PhotoNotifier.check(getApplicationContext());
            } catch (Exception ignored) {
                // Network errors are retried at the next check.
            } finally {
                PhotoNotifier.scheduleNext(getApplicationContext(), params.getJobId());
                jobFinished(params, false);
            }
        }, "fodoc-photo-check");
        worker.start();
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) {
        Thread running = worker;
        if (running != null) running.interrupt();
        return true;
    }
}
